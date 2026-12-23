# 32: What the page does after an action is told truthfully, and no page can hold a tool

**What to build:** The receipts of ticket 25 stay fast, and an Agent is never told something wrong, left without a navigation, or held up by what a page does to its own timers.

**Blocked by:** 25 (merged)

**Status:** resolved

**What is known:** Found by the independent review of ticket 25, in the browser, compared with the code before it. The code is in `mcp/page-watch.ts`, `mcp/phase-two-tools.ts` and `mcp/page-scripts.ts`.

- [x] **A page cannot make an action hang.** `react` and `settle` waited on the page's own `setTimeout` without a deadline. A page that clears all its timers held a click for about 45 s (3 of 3; before ticket 25: under 1 s), a page with a replaced `setTimeout` until the 60 s limit. Tests: "a page can neither hold a tool through its timers nor notice what watches it", "an action on a page that stops answering ends in time and says what is not known"
- [x] **A navigation that starts shortly after an action is told as one.** With `location.href` set 50 ms after the click, `navigated`, `url` and `title` were missing in the receipt in 3 of 5 clicks, and in 5 of 5 when a second click followed, which then failed with `ELEMENT_NOT_FOUND` or a raw `CDP_ERROR: Cannot find context`. Before ticket 25: told in 10 of 10. Test: "a navigation that starts after the receipt is told with the next result", also with 15 delays from 10 to 150 ms and a second click
- [x] **A screenshot or snapshot does not show a half-changed page that the old wait covered.** Content in an iframe that ended 100 to 180 ms after its first text was missing in 12 of 12 (before: 0 of 12). A CSS fade of 300 ms after a click was caught half way in 3 of 3 (before: 0 of 3). Shadow roots: by reading only, now confirmed. Test: "screenshot waits for what the page cannot be asked about and for running animations, but not for endless ones"
- [x] **The page cannot notice or mislead the watcher, or the Technical specification says what it can do.** The watcher runs in an isolated world; a page that wraps `MutationObserver` and `addEventListener` sees nothing. What is left to a page is under "What a page can do to the watcher" in the Technical specification. Test: the first one above
- [x] **A tab that the Agent opened itself is not told as opened by the page.** Test: "a tab of the Agent is not told as opened by the page"
- [x] **`checked` is reported only for controls that can be checked.** `browser_type` returned `state: {checked: false}` for a password field. Test: "a receipt keeps a password out and gives a checked state only for what can be checked"
- [x] **A password stays out of a receipt also if the page turns the field into a text field on Enter.** Older than ticket 25: 2 of 3 before, 3 of 3 after it. Test: the same
- [x] Each point has a test that failed before the fix. All six new tests (five in `tests/e2e/results.test.ts`, one in `tests/e2e/screenshot-settle.test.ts`) failed on `abd04c3`
- [x] The benchmark on the development machine shows that the gain of ticket 25 is kept, apart from 9 ms at a click; the figures are in this ticket

## What was built

- **The watcher runs in an isolated world** (`Page.createIsolatedWorld`), created once for each document. Tried in Chromium: timer numbers are *not* separate there. A page that clears the numbers 0 to n also clears the timers and drawn frames of the isolated world. `scheduler.postTask` has no number and survives; it also exists on plain HTTP pages, and a tab in the background for 400 s still kept its time.
- **The watcher no longer gets the target element.** Objects of the page's world cannot be passed into the isolated one, and a custom element shows its properties only in the page's world. So the check before the input says whether the target has an ARIA state or is out of sight, and the state and value are read with a command of their own, which is left out if the control had no state and nothing changed.
- **Deadlines outside the page** for the reaction, a new document, settling, scrolling and emulation. The receipt then says in `note` that the action ran and that what the page shows is not known.
- **Late navigations** are noted from Chrome's events when a tool starts and again when it ends. A page that is on its way out is waited for before the next tool that needs the page, up to 1 s from when it asked for the document.

## Figures

`bench/run.ts` on the development machine, medians in ms. Before: `abd04c3`. Other agents ran browser tests all the time.

- **Quiet pair:** the only two runs one after the other in which nothing looks disturbed (load 6 falling to 4).
- **Under load:** four pairs with both versions running at the same moment (load 12 to 25); the median of the four, with the lowest and highest.

| Measure (ms) | Before, quiet | After, quiet | Before, under load | After, under load |
| --- | --- | --- | --- | --- |
| Overhead | 1.1 | 1.5 | 2.2 (1.3-3.1) | 2.6 (1.4-3.8) |
| Click | 70 | 69 | 314 (184-477) | 381 (178-576) |
| Navigating click | 149 | 130 | 480 (280-796) | 518 (265-792) |
| Wait | 77 | 73 | 115 (92-145) | 116 (112-158) |
| Snapshot | 25 | 21 | 49 (39-70) | 51 (32-63) |
| Type | 81 | 89 | 344 (167-373) | 315 (214-335) |
| Screenshot | 84 | 84 | 121 (101-149) | 135 (99-143) |
| Whole task | 3173 | 2782 | 10430 (5287-16041) | 11383 (5206-17142) |

The quiet pair is near the figures of ticket 25 (click 63, type 77, screenshot 83). Under load the click was slower than before in three of four pairs, by 18 to 25%. A click on a control with a state and typing need one more command than before, which reads the state or value. The quiz also shows its answer 40 ms after the click: a receipt that is not out by then waits the full 100 ms, so a small delay can cost much on a busy machine. In five more pairs run in turn, the load changed too much between the runs to compare them.

**Five runs of each version in turn on a quiet machine** (2026-12-23 19:41 to 19:50, no other work, load 2 to 3); the median of the five medians, with the lowest and highest. Before ticket 25 a click took 239 ms and the whole task 5071 ms.

| Measure (ms) | Before | After |
| --- | --- | --- |
| Overhead | 1.2 (1.1-1.2) | 1.2 (1.2-1.3) |
| Click | 59 (56-62) | 69 (68-70) |
| Navigating click | 127 (127-128) | 122 (121-125) |
| Wait | 71 (70-72) | 70 (69-71) |
| Snapshot | 20.1 (19.7-22.4) | 20.6 (19.8-21.0) |
| Type | 76 (72-78) | 78 (76-78) |
| Screenshot | 83 (83-84) | 83 (83-83) |
| Whole task | 2626 (2605-2649) | 2718 (2690-2779) |

The click is slower by 9 ms, and no run of one version reaches into the range of the other.

## Also found

- A look for late modals that failed because the page was busy counted as a look that found nothing, so the modal was never told (found by reading). The engine now looks again with the next tool.
- A route change inside an iframe was told as `navigated: "same-document"` of the page.
- Not changed: `browser_wait` with a `function` whose promise never settles, and any command that reads from a page that is computing, end after the usual 45 s, not after `timeoutMs`. That was so before ticket 25.

## Review

Codex was out of credits, so both reviews (standards and spec) are self-reviews by the author. No independent reviewer has read any change of this ticket. It found one defect, now fixed: a navigation during the last look at the page gave `navigated: true` without `url`, and nothing told it later. The first full test run found another in this work: every action with `waitForText` took over 9 s, because its deadline was no whole number and the extension refused the command. Fixed; the first test in `tests/e2e/results.test.ts` now has a time limit for it. Most worth a second look: `mcp/page-watch.ts`, `runActionBody` and `readyFor` in `mcp/phase-two-tools.ts`, and `onPage` in `mcp/engine.ts`.

## Decisions for the owner to review

- **A page that does not answer costs an action about 3 s, and then the receipt says so.** Alternatives: wait for the full 45 s and know more, or fail with `TIMEOUT`, which invites the Agent to repeat an action that ran. Undo: `ANSWER_MS` in `mcp/page-watch.ts`.
- **Pictures wait for animations that end within 500 ms**, and not at all for endless or longer ones. A fade of 600 ms can still be caught half way. Alternative: a higher limit, which slows pictures of pages that start short animations all the time. Undo: `ANIMATION_LIMIT_MS`.
- **Pages with an iframe, a custom element or an open shadow root always get the full quiet wait of 120 ms**, as before ticket 25. Alternative: watch open shadow roots and same-origin iframes too, which is faster but larger and still blind for the rest.
- **An action whose page changed between finding the target and the input is refused with `PAGE_NAVIGATED`**, because something else can be at that place now. Alternative: find the target again in the new page, which could click something the Agent has never seen.
- **Finding, checking and reading a target stay in the page's own world.** A page can make them answer wrongly about itself. Alternative: the isolated world for them too, which loses the state of custom elements.
- **A password field that the page shows as text after typing is still visible in a snapshot**, because the page shows it to everybody. Only the receipt leaves it out.
