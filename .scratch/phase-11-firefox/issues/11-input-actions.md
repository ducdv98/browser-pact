# 11: Agent input under permits

Status: ready-for-agent
Category: enhancement
Blocked by: 09, 10
Spec: [../spec.md](../spec.md)

## What to build

`browser_click`, `browser_type`, `browser_press`, `browser_hover`, `browser_scroll`, `browser_select`, with the Shield admitting exactly the Agent's events, a mouse pointer, and one input step per command, where a whole click is one step.

## Acceptance

- The input tests for these tools pass against Firefox.
- Input race: no human click reaches the page during an Agent typing burst, and all Agent keys land.
- A press without its click is reported as `INPUT_INTERRUPTED`.
- Take over and Stop take effect between two steps of a long input.

## Comments

**2026-12-28, from ticket 01.** Send a click as one step under one permit. Three steps lost 8-11 clicks in 100 at 5 clicks a second and all of them while the Person hammered; one step lost 0-1 and 13-15. Take over takes effect between clicks. Permits need deadlines and re-asking: one went unanswered for 8 s on a loaded machine. Input dropped under an HTTP sign-in prompt shows as a permit that saw nothing.
