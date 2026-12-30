# 15: Evaluate, wait, scripts and Repro reports

Status: done
Category: enhancement
Blocked by: 11, 14
Spec: [../spec.md](../spec.md)

## What to build

`browser_evaluate`, `browser_wait`, `browser_run`, `browser_report`.

## Acceptance

- Their tests pass against Firefox.
- A script stops at Take over and Stop.

## Comments

2026-12-30: Built, reviewed and merged. Typecheck, build, 367 unit tests, 113 Firefox tests and all 53 Chrome e2e files pass locally, on X11. Not run in CI. The review fixes were not reviewed a second time.

- A script stops at Take over and Stop within limits listed in `docs/Firefox development.md`: synchronous code runs until it returns, and property handlers such as `element.onclick`, work handed to the page or another window, workers, message channels and requests already sent keep going. Only some of these limits have a test.
- The side panel has no Repro view, so the Person cannot copy or save a report from it.
- The report tests were written after the code.
- Also fixed: a new Firefox Space could be returned while its tab still said `about:blank`; and the 1 s limit on the driver's `hello` was too short under load.
