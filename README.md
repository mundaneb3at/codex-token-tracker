# Codex Token Tracker

<!-- mobile-diagram -->
<p align="center"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagram-mobile-dark.svg">
  <img src="docs/diagram-mobile-light.svg" width="360" alt="Token report from synthetic records">
</picture></p>

A zero-dependency Node.js service that turns [OpenAI Codex CLI](https://github.com/openai/codex)'s
local session logs into usable operational data: a **live HTTP dashboard**, a **JSON API** for
scripting, and a **CLI report** for the terminal — all served from one small `http.createServer`
process with no external dependencies and no network calls beyond reading local files.

Point it at a Codex session directory and it answers three questions a heavy Codex user actually
cares about: how much of my token spend is cache reuse vs. fresh context, how close am I to my
5-hour / weekly rate limit and when does it reset, and which of my recent sessions are burning the
most tokens.

## What it does

Codex CLI writes detailed `token_count` events (input/cached/output/reasoning tokens, context
window, rate-limit percentages) to local JSONL session logs, but exposes none of it as a running
total, a trend, or a reset countdown. This project reads those logs and turns them into:

- **A live dashboard** — usage-left meter, cache health, per-session token table, auto-refreshing
  client-side JavaScript polling a JSON endpoint every 5 seconds.
- **A JSON API** (`GET /api`) — the same computed data, for anyone who wants to build their own
  dashboard, alert, or log-shipping pipeline on top of it.
- **A CLI report** — the same numbers as plain text, for terminal-only workflows and CI logs.
- **A terminal-title quota wrapper** (`src/codex-with-quota.js`) — runs Codex CLI as a child process
  while keeping a live quota countdown in the terminal tab title.

## Diagram

```mermaid
flowchart LR
    logs[("sessions/**/*.jsonl")] --> walk["walkJsonl"]
    index[("session_index.jsonl")] --> names["readSessionNames"]
    subgraph tracker["src/tracker.js"]
        walk --> parse["parseSession<br/>latest token_count per session"]
        names --> parse
        parse --> analyze["analyze<br/>totals, cache health, quota windows"]
        analyze --> report["printReport<br/>printQuota"]
        analyze --> json["--json"]
        analyze --> serve["serve<br/>127.0.0.1:4269"]
    end
    entry["codex-token-tracker.js<br/>bin/codex-token-tracker.js"] -->|main| tracker
    serve -->|GET /api| api["JSON"]
    serve -->|any other path| page["dashboard HTML"]
    page -->|polls every 5 s| api
    analyze --> wrapper["src/codex-with-quota.js"]
    wrapper --> title["terminal tab title"]
    wrapper --> codex["Codex CLI child process"]
```

`src/tracker.js` is the entire implementation: a JSONL file walker, a session parser, a
usage/cache aggregator, a CLI printer, an HTML generator, and an `http.createServer` — all in one
file, no framework.

1. **Walk** every `.jsonl` file under the sessions directory.
2. **Parse** each line; extract session metadata (title, cwd, first user message) and the latest
   cumulative `token_count` event per session (so intermediate events are never double-counted).
3. **Aggregate** into all-time and today totals, plus a per-day breakdown.
4. **Classify cache health** from `cached_input_tokens / input_tokens`: Excellent (85%+), Good
   (65–84%), Weak (35–64%), Cold (<35%). See `docs/cache-efficiency.md`.
5. **Resolve quota windows.** Codex reports a short (5-hour-class) and a weekly rate-limit window,
   but not consistently by slot — `window_minutes` decides which is which, not slot position (a
   `prolite`-style plan can report the weekly window in the "primary" slot). Reset time comes from
   an absolute `resets_at` timestamp when logged, or is estimated from the token event's own
   timestamp plus `resets_in_seconds`. See `docs/weekly-reset.md`.
6. **Serve.** `GET /api` returns the same computed object as JSON; every other path returns the
   dashboard HTML, which polls `/api` every 5 seconds and repaints without a reload.

## How to run it

```powershell
npm run serve
# → http://127.0.0.1:4269 (dashboard, auto-refreshes every 5s)
# → http://127.0.0.1:4269/api (same data as JSON, for scripts/dashboards)
```

### Quick start

```powershell
git clone https://github.com/mundaneb3at/codex-token-tracker.git
cd codex-token-tracker
node codex-token-tracker.js          # today's usage report
node codex-token-tracker.js --serve  # dashboard + JSON API at :4269
```

No `npm install` needed — the whole tool is Node built-ins (`fs`, `path`, `os`, `http`).

By default it reads from `~/.codex/sessions` (Codex CLI's default session log location:
`%USERPROFILE%\.codex\sessions` on Windows, `~/.codex/sessions` on macOS/Linux). Override the
location with either flag or environment variable:

```powershell
# one-off override for a single run
node codex-token-tracker.js --data-dir=/path/to/.codex

# environment override (CODEX_SESSIONS_DIR wins even when --data-dir is also set;
# CODEX_HOME does not)
$env:CODEX_HOME = "D:\alt-codex-home"
$env:CODEX_SESSIONS_DIR = "D:\alt-codex-home\sessions"
```

Try it against the bundled synthetic fixture without touching any real Codex data:

```powershell
node codex-token-tracker.js --all --data-dir=tests/fixtures/codex-home
```

### CLI reference

```powershell
node codex-token-tracker.js                # today's report
node codex-token-tracker.js --all           # all-time report
node codex-token-tracker.js --json          # raw JSON dump, for scripting
node codex-token-tracker.js --quota         # quota only
node codex-token-tracker.js --quota --compact   # one-line quota summary
node codex-token-tracker.js --quota --watch     # live-updating quota line in-place
node codex-token-tracker.js --serve --port=4269 # dashboard + JSON API

# npm aliases for the same commands
npm run report
npm run report:all
npm run quota
npm run quota:compact
npm run quota:watch
npm run serve

# run Codex CLI itself with a live quota countdown in the terminal tab title
npm run quota:codex
```

Example compact quota line:

```text
5h 99.0% left (resets 4h 59m) | weekly 85.0% left (resets 4d 15h) | plan plus
```

## How it is checked

```powershell
npm test
```

`tests/tracker.test.js` (Node's built-in `node:test` runner) covers: session-label priority
(explicit title → cwd fallback → first user message → untitled), quota-window resolution
(including the `resets_in_seconds` estimate and the prolite weekly-in-primary-slot case), the
`CODEX_SESSIONS_DIR` environment override, the CLI entry point run as a real subprocess, and the
`--serve` HTTP server answering real requests against `/api` and `/`. All fixtures under
`tests/fixtures/` are synthetic (dated in 2099) — no real Codex session data ships in this repo.
CI (`.github/workflows/ci.yml`) runs the same suite on Ubuntu and Windows with Node 20, on pushes
to `main` and on pull requests to it.

## Limits

- Read-only: this tool never modifies Codex's logs and never sends your OpenAI/Codex credentials
  anywhere — it only reads local JSONL files.
- Codex exposes a quota **percentage**, not a fixed token allowance, so the dashboard reports the
  official percentage (one decimal place of display resolution) rather than inventing a token
  conversion.
- Session totals use the latest `total_token_usage` event per session, so cumulative in-session
  events are never double-counted.
- On Windows with a current Node.js, `npm run quota:codex` stops with `spawn EINVAL` before Codex
  starts (seen on Node 24.15.0): Node no longer starts `.cmd` files without a shell. The report,
  quota and dashboard commands do not start Codex and are not affected.
- The dashboard listens on `127.0.0.1` only and has no login.

## Folder layout

```text
codex-token-tracker/
  bin/                 npm-link CLI entry point
  docs/                cache-efficiency and weekly-reset explainers
  scripts/             optional Windows Terminal split-pane launcher
  src/                 tracker.js (core) + codex-with-quota.js (wrapper)
  tests/               node:test suite + synthetic fixtures
  codex-token-tracker.js
  package.json
```

## For coding agents

See [AGENTS.md](AGENTS.md).

## License

MIT — see [LICENSE](LICENSE).
