# Codex Token Tracker

Raw session logs hide which model is burning your quota, so this plain-text terminal report groups usage by model, keeps input and output counts separate, and reconciles every total.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/tracker-dark.svg">
  <img width="480" src="docs/diagrams/tracker-light.svg" alt="Synthetic usage records are grouped by model and displayed in a terminal report.">
</picture>

- **What:** A read-only CLI report and local dashboard for Codex JSONL session logs (`mundaneb3at/codex-token-tracker`).
- **How:** Groups `token_count` and `rate_limits` events by model, separates input/cached/output counts, and reconciles every total row without touching source logs or credentials.
- **Run:** `python3 -m unittest discover -s tests` (staged smoke check, exit `0`) or `node codex-token-tracker.js --all --data-dir=tests/fixtures/codex-home`.

Interactive 3D view: [mundaneb3at.github.io/showroom](https://mundaneb3at.github.io/showroom/)

## Pilot Architecture

- **Scope & boundary:** Read-only local CLI and `127.0.0.1` dashboard over logged metadata; deterministic reconciliation prevents double-counting cumulative session events.
- **Verification contract:** Order-invariant, text-reconciled fixture tests (`--json` / terminal parity); see [Pilot Architecture](docs/PILOT-ARCHITECTURE.md).

## Deep Docs

- [CLI & Dashboard Reference](docs/CLI-REFERENCE.md)
- [Verification & Provenance](docs/VERIFICATION.md#codex-token-tracker)
- [Pilot Architecture](docs/PILOT-ARCHITECTURE.md)
