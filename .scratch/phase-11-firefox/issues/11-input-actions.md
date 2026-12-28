# 11: Agent input under permits

Status: ready-for-agent
Category: enhancement
Blocked by: 09, 10
Spec: [../spec.md](../spec.md)

## What to build

`browser_click`, `browser_type`, `browser_press`, `browser_hover`, `browser_scroll`, `browser_select`, with the Shield admitting exactly the Agent's events, one input step per command, and a mouse pointer.

## Acceptance

- The input tests for these tools pass against Firefox.
- Input race: no human click reaches the page during an Agent typing burst, and all Agent keys land.
- A press without its click is reported as `INPUT_INTERRUPTED`.
- Take over and Stop take effect between two steps of a long input.
