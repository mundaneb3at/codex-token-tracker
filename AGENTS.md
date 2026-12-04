# AGENTS.md

Notes for coding agents working in this repository. People should start with `README.md`.

## Checks

- Tests: `node tests/tracker.test.js`
- Fixture report: `node codex-token-tracker.js --all --data-dir=tests/fixtures/codex-home`
- Patch whitespace: `git diff --check`

## Files

- `src/tracker.js` - aggregation, report and dashboard.
- `src/codex-with-quota.js` - runs Codex with a quota line.
- `codex-token-tracker.js`, `bin/codex-token-tracker.js` - entry points.
- `tests/tracker.test.js`, `tests/fixtures/` - fixture checks.

## Rules

- Without `--data-dir` the tool reads real local Codex sessions. Use the fixture path in tests and examples.
- Never commit a real session file or a report made from one.
- Terminal output does not show that the dashboard works. Open the `--serve` page to check it.
