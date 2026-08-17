# Cache Efficiency

Codex logs token usage events in local session JSONL files. Recent logs include
both `input_tokens` and `cached_input_tokens`, which lets this tracker calculate:

```text
cache efficiency = cached_input_tokens / input_tokens
```

How to read it:

- `85%+` is excellent. Your stable context is being reused well.
- `65% - 84%` is good. Caching is helping, but there is still meaningful fresh input.
- `35% - 64%` is weak. The session is getting a lot of uncached context.
- Below `35%` is cold. This is either new context or an older log without detailed cache fields.

The tracker also shows `uncached input`, which is:

```text
input_tokens - cached_input_tokens
```

That number is often more useful than total tokens. If total input is huge but uncached input is small,
the setup is working. If uncached input keeps climbing fast, start a focused new thread or move stable
context into project files instead of repasting it.

This tracker does not estimate dollars because Codex Desktop plan usage is not a simple public
per-token bill. It is meant to answer: "Is cache reuse healthy?"
