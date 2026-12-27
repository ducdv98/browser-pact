# Measure reply sizes and record the baseline

Status: resolved

## What

An end-to-end test drives the MCP server through fixed scenarios on local pages and records the characters of every reply, plus the tool list and server instructions.

Scenarios: a long table (500 rows), a large app-like page (navigation, sidebar, cards, long links), a noisy console (200 messages with stack traces), a large API response read with `browser_network get` and with `browser_evaluate`, and a form flow with action receipts and `snapshot: true`.

## Acceptance

- Sizes are recorded in a committed file, and a command rewrites it.
- The test fails when a size exceeds its recorded value by more than 2%, and names the scenario.
- Parts that vary between runs (ports, tab ids, times) do not make it flaky: three runs in a row pass.
- No product behaviour changes.
