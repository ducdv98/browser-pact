# 14: Network, console, interception and emulation

Status: ready-for-agent
Category: enhancement
Blocked by: 08
Spec: [../spec.md](../spec.md)

## What to build

`browser_network`, `browser_console`, `browser_intercept`, `browser_emulate`. Emulation only as far as Firefox supports it; the rest answers that it is not available.

## Acceptance

- Their tests pass against Firefox, with credentials masked as in Chrome.
- Take over and hand-off lift interception and emulation.
- What emulation cannot do in Firefox is listed in the Technical specification.
