# Weekly reset timestamps

The tracker reads the latest rate_limits object attached to a token_count event.
Codex identifies the five-hour quota as primary and the weekly quota as
secondary.

For either window, reset time is resolved in this order:

1. resets_at: an absolute Unix timestamp. The tracker converts it directly.
2. resets_in_seconds: a relative countdown. The tracker estimates the absolute
   reset timestamp by adding it to the enclosing token event timestamp.

The second form is an estimate because it depends on the logged observation
time, but it is deterministic from session data and does not use the network or
the machine clock.

A window_minutes value only describes the total window length. It does not say
when the current window began or how much time remains, so it cannot support a
reset estimate by itself. If neither reset field is present, the report prints:

    reset unknown (not present in session data)