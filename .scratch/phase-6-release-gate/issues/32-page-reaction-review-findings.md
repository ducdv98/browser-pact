# 32: What the page does after an action is told truthfully, and no page can hold a tool

**What to build:** The receipts of ticket 25 stay fast, and an Agent is never told something wrong, left without a navigation, or held up by what a page does to its own timers.

**Blocked by:** 25 (merged)

**Status:** ready-for-agent

**What is known:** Found by the independent review of ticket 25, in the browser, compared with the code before it. The code is in `mcp/page-watch.ts`, `mcp/phase-two-tools.ts` and `mcp/page-scripts.ts`.

- [ ] **A page cannot make an action hang.** `react` and `settle` wait on the page's own `setTimeout` without a deadline. A page that clears all its timers held a click for about 45 s (3 of 3; before: under 1 s), a page with a replaced `setTimeout` until the 60 s limit
- [ ] **A navigation that starts shortly after an action is told as one.** With `location.href` set 50 ms after the click, `navigated`, `url` and `title` were missing in the receipt in 3 of 5 clicks, and in 5 of 5 when a second click followed, which then failed with `ELEMENT_NOT_FOUND` or a raw `CDP_ERROR: Cannot find context`. Before: told in 10 of 10
- [ ] **A screenshot or snapshot does not show a half-changed page that the old wait covered.** Content in an iframe that ended 100 to 180 ms after its first text was missing in 12 of 12 (before: 0 of 12). A CSS fade of 300 ms after a click was caught half way in 3 of 3 (before: 0 of 3). Shadow roots: by reading only
- [ ] **The page cannot notice or mislead the watcher, or the Technical specification says what it can do.** The watcher runs in the page's own world; a page that wraps `MutationObserver` and `addEventListener` saw it
- [ ] **A tab that the Agent opened itself is not told as opened by the page**
- [ ] **`checked` is reported only for controls that can be checked.** `browser_type` returned `state: {checked: false}` for a password field
- [ ] **A password stays out of a receipt also if the page turns the field into a text field on Enter.** Older than ticket 25: 2 of 3 before, 3 of 3 now
- [ ] Each point has a test that failed before the fix
- [ ] The benchmark on the development machine shows that the gain of ticket 25 is kept; the figures are in this ticket
