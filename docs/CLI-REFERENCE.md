# Codex Token Tracker — CLI & Dashboard Reference

A local, read-only usage tracker for Codex Desktop JSONL session logs.

Default log directory (resolved per user account, never hardcoded):

```text
%USERPROFILE%\.codex\sessions
```

Codex records `token_count` events there, including input tokens, cached input tokens, output tokens, reasoning tokens, total tokens, context window, and rate-limit metadata. This tracker turns those logs into a reconciled CLI report or a local web dashboard.

## Folder Layout

```text
codex-token-tracker/
  bin/                 command entry point
  docs/                notes about cache efficiency and reset windows
  logs/                optional server logs
  src/                 tracker implementation
  codex-token-tracker.js
  package.json
  README.md
```

## Run a Report

Run these from the `codex-token-tracker/` folder so paths stay relative to the repository root:

```powershell
node codex-token-tracker.js
```

### Quota Checks

Quota only:

```powershell
npm run quota
```

Preferred inside Codex chat: type `/quota` (runs the compact quota check once and reports a single line).

Compact one-line quota display:

```powershell
npm run quota:compact
```

Example output:

```text
5h 99.0% left (resets 4h 59m) | weekly 85.0% left (resets 4d 15h) | plan plus
```

Live quota line for a separate terminal pane:

```powershell
npm run quota:watch
```

Run Codex with a live quota countdown in the same terminal tab title:

```powershell
npm run quota:codex
```

### Full History, JSON & Fixtures

All-time totals:

```powershell
node codex-token-tracker.js --all
```

Machine-readable JSON output:

```powershell
node codex-token-tracker.js --json
```

Run against a synthetic fixture or alternate Codex data directory (containing `sessions/` and optional `session_index.jsonl`):

```powershell
node codex-token-tracker.js --all --data-dir=tests/fixtures/codex-home
```

Staged Python stdlib smoke check:

```sh
python3 -m unittest discover -s tests
```

## Run the Local Dashboard

```powershell
node codex-token-tracker.js --serve --port=4269
```

Then open `http://127.0.0.1:4269`. The page refreshes Codex's quota data every 5 seconds and updates the reset countdown every second. Its main feed shows the limiting quota window as `usage left`, formatted to one decimal place.

## Accounting & Reliability Notes

- Requires no OpenAI or Codex credentials and never modifies Codex logs.
- Cache efficiency is calculated as `cached_input_tokens / input_tokens` (see `docs/cache-efficiency.md` in the source repo).
- Quota status reads the latest logged `rate_limits` event: `primary` is the 5-hour window and `secondary` is the weekly window.
- Codex plan logs expose a quota percentage rather than a fixed remaining-token allowance; the dashboard reports the official percentage instead of inventing a token conversion. One decimal place is display resolution; source accuracy is limited to the precision Codex logs provide.
- Reset timestamps use `resets_at` when logged, or are estimated from the token event timestamp plus `resets_in_seconds` (see `docs/weekly-reset.md` in the source repo).
- `npm run quota:codex` keeps the countdown visible in the terminal/tab title while Codex owns the TUI screen. The preferred normal workflow is `/quota` or `npm run quota:compact`.
- Session totals use the latest `total_token_usage` event per session so cumulative events are not double-counted.
