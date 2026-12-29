# 14: Network, console, interception and emulation

Status: done
Category: enhancement
Blocked by: 08
Spec: [../spec.md](../spec.md)

## What to build

`browser_network`, `browser_console`, `browser_intercept`, `browser_emulate`. Emulation only as far as Firefox supports it; the rest answers that it is not available.

## Acceptance

- Their tests pass against Firefox, with credentials masked as in Chrome.
- Take over and hand-off lift interception and emulation.
- What emulation cannot do in Firefox is listed in the Technical specification.

## Comments

2026-12-29: Built, reviewed and merged. Typecheck, build, 329 unit tests, 55 Firefox tests and all 53 Chrome e2e files pass locally, on X11. Not run in CI. The review fixes were not reviewed a second time.

- What Firefox cannot emulate is listed in the Technical specification. Worker and service worker requests are not listed or intercepted. A popup's first requests can be missing, and what a page logs between Give back and the Agent's next command is usually not listed.
- After a killed Session holder, the tabs are left as they are: paused requests and emulation last until Firefox restarts, so a tab with interception rules gets no answer to further requests.
- Lifting on Agent disconnect, and Take over while a request is paused, are tested at unit level only.
- With collection on, typing is slower on a page that makes a request per key (about 27 s against 20 s for 400 keys), which made the intermittent input race of ticket 11 show more often.
