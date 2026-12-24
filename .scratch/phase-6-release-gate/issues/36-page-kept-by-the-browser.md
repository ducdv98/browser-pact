# 36: A page that comes back from the browser's memory works, and keeps the Person's input out

**What to build:** After a step back or forward to a document that Chrome kept (back/forward cache), the overlay is connected again: the Agent can act, the Dock works, and the Person's input stays off the page during an action.

**Blocked by:** None

**Status:** resolved

**What is known:** Found by ticket 35; older than its change. After `history.back()` to such a document every click failed with `PAGE_NAVIGATED: The frame has no overlay`, for the 24 s that were tried, until the page was loaded again. The overlay does not connect again. Whether the shield and the Dock work on such a page was not checked.

- [x] It is known, with a test, whether the Person's input reached such a page during an action before the fix. It did, when the page was kept while the Person was in control: see the table
- [x] The Agent clicks, types and takes a snapshot on it, also after several steps back and forth. Proven by `kept-page`, "the Agent works and the Person's input stays out…" (three rounds)
- [x] The Dock shows the current state, and Take over, Pause and Stop work there. Proven by `kept-page`, "a page that comes back shows who is in control now, and its Dock works"
- [x] The same holds for a frame of such a page. Proven by `kept-page`, "a frame of the same site works…" and "a frame of another site works…"
- [x] The Technical specification describes it, under "Layer 1: the shield"
- [x] The fix starts with a failing test. All five tests of `kept-page` fail with the old `overlay.ts`

## How serious it was

Chrome closes the ports of a page that it keeps and does not tell the page, so the overlay went on with a dead port and what it knew before. Seen in headless Chromium on Linux before the fix, one run each, right after the step back and 3 s later. `pageshow` with `persisted` proved that Chrome had kept the page.

| Kept while | Back while | The Person's click and key | Dock |
| --- | --- | --- | --- |
| Agent in control | Agent in control | kept out | looks right, but Take over does nothing |
| Agent in control | Person in control | **kept out: the Person is locked out of their page** | shows the Agent in control |
| Person in control | Agent in control | **reach the page during an action** | shows "You're in control" |
| Person in control | Person in control | reach the page, as they should | looks right |

Only the main page was tried this way before the fix, not a frame. In every case the Agent's own input was refused. So both promises were broken: the shield, and that the Person is never locked out. The shortcut still changed who is in control, but the page did not follow. Loading the page again helped.

## What was built

On `pageshow` with `persisted`, the overlay of each frame drops the dead port with the permit and the inert blocker of the old action, and connects again (`extension/src/overlay.ts`, at the end, and `returning`). A shield that was up stays up until the worker answers; the Dock and the effects stay hidden until then. Proven by `kept-page`, "a page that comes back keeps its shield, and shows nothing old, until the extension answers", which also fails when only that part is taken out.

Chrome does not promise to keep a page: in one run it dropped one (`IgnoreEventAndEvict`, cause not known). The tests repeat such a try, at most eight times.

The review of the change was the author's own. Nobody else has read it.

## Decisions for the owner to review

- **A shield that was up stays up until the worker answers.** If the Person took over meanwhile, the page is closed to them for that moment. Alternative: start open, as a new page does, which lets the Person's input in during an action. Undo: end the `pageshow` listener after `connect()`.
- **A page kept without a shield is open until the worker answers**, as every new page is. Alternative: put a shield up on every page that comes back, also outside a Space.
