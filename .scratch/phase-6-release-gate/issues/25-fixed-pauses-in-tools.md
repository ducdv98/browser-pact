# 25: Tool calls do not wait longer than they need

**What to build:** Click, type and screenshot meet their performance targets, or the targets and the rules that make them impossible are brought into agreement.

**Blocked by:** 03 (Phase 2 follow-ups), 07 (Scripted benchmark), 24 (The agent field is cheap without WebGL)

**Status:** resolved (the pauses and the contradiction are gone; the owner set new targets in ticket 44, and the hosted benchmark meets them)

**What is known:** Found by ticket 07. In `mcp/phase-two-tools.ts`, `browser_click` always waits 60 ms and then 100 ms, `browser_type` 100 ms, and `browser_screenshot` waits for 120 ms without page changes. The click target is 30 ms. The 100 ms wait serves the rule that an HTML modal is reported if it opens within 100 ms after the action, so the Technical specification contradicts its own target.

- [x] Each fixed pause is removed, shortened or replaced by an event, or the ticket says what it protects (table below)
- [x] The modal rule and the click target in the Technical specification agree; the choice is listed for the owner ("Page reaction" and `modal` in the Technical specification; first decision below)
- [x] No test is loosened (no assertion was removed or changed; new: `tests/e2e/results.test.ts`, "a receipt waits for a page that reacts, and what opens later is told with the next result", and a quiet page changed by a tool in `tests/e2e/screenshot-settle.test.ts`)
- [x] The benchmark's figures before and after are recorded (table "Figures")

## What the pauses protected, and what replaced them

All four came with the first version of these tools; no commit or test gave a reason.

| Pause | Protected | Now |
| --- | --- | --- |
| Click, 60 ms | A control that shows its new state late (`aria-expanded` and so on) | Up to 60 ms, only while a control with an ARIA state has not changed it. Clicks in iframes keep the pause |
| Click and type, 100 ms | Modals, requests, navigation and tabs that begin after the input | Nothing if the page shows no reaction; otherwise up to 100 ms after the input or the last request. Navigation is told by Chrome's own events |
| Screenshot, 120 ms | A picture taken in the middle of a change | The same 120 ms, but counted from the last change, request or tool, so a quiet page has already served it |

Other time removed: a click made 15 requests one after the other and now makes 9 in 4 rounds (before the action, the check of the target, the input, the reaction); a snapshot sends its 5 reads together and one less; an image is sent back before the overlay is shown again.

## Figures

`bench/run.ts` on the development machine (Linux arm64, Chromium, load 1 to 3), not on the benchmark machine. Five runs before and five after, in alternation; the median of the five medians, with the lowest and highest. Before: `phase-6-work` with tickets 11, 16, 28 and 31. Limit: target plus 20%.

| Measure (ms) | Before | After | Target (limit) | Within the limit |
| --- | --- | --- | --- | --- |
| Overhead | 1.3 (1.2-1.6) | 1.3 (1.2-1.6) | 0.5 (0.6) | no, not changed by this ticket |
| Click | 239 (233-241) | 63 (59-64) | 25 (30) | no |
| Navigating click | 251 (246-252) | 129 (127-131) | 57 (68.4) | no |
| Wait | 71 (70-73) | 71 (70-74) | 73 | yes |
| Snapshot | 28.6 (26.9-31.6) | 20.7 (19.5-22.4) | 12 (14.4) | no |
| Type | 205 (195-213) | 77 (70-78) | 21 (25.2) | no |
| Screenshot | 200 (200-200) | 83 (83-83) | 75 (90) | yes |
| Whole task | 5071 (4919-5131) | 2699 (2610-2763) | 1450 (1740) | no |

No fixed pause is left in the click and type of the quiz site. Traces taken under load, so only roughly right, show where the rest goes:

- **Input gate:** the batch of one click took 25 ms at best, as much as the whole target. It has three steps, and each asks the page, opens and closes the gate and withdraws the permit; the mouse move also waits for a frame. Typing needs two batches, because the focus is checked in between. This ticket did not change the gate.
- **Round trips:** each command passes the Broker and the extension. A click has 4 rounds.

**Settled on 2026-12-26 in ticket 44:** the owner chose new targets, and the input gate stays as it is. The targets in the table above are the old ones. The proposal was: measure on the benchmark machine first. If click and type still miss, make a ticket for the input gate (one permit for the steps of one click, no wait for a frame at the move), with the input-race measure as its guard. Only then decide on the targets.

## Also found

- **A recording could be reported as started with 0 frames.** The start waited for the first frame to arrive, not for its file. The faster tools made `tests/e2e/record-first-frame.test.ts` fail now and then. Fixed in `mcp/recorder.ts`; test: "a start waits until the frame that came with it is stored" in `tests/unit/recorder.test.ts`, which fails without the fix.
- A shortcut that looked at the tab less often before each command was tried and taken out: it gained nothing that could be measured on click, type and screenshot.

## Review

Codex was out of credits, so both reviews (standards and spec) are self-reviews by the author. No independent reviewer has read any change of this ticket. Most worth a second look: `mcp/page-watch.ts`, `runActionBody`, `resolve` and `beforeTool`, and the overlay's return in `extension/src/background/capture.ts`.

## Decisions for the owner to review

- **A receipt waits only when something suggests that the page reacts, and what comes later is told with the next result.** Neither half is enough alone. Nothing can see a timer that the page has set, so waiting by signs alone would hide a modal that opens 50 ms after a click without any other change. Reporting late alone would split most ordinary modals from the click that opened them. Alternatives:
  - *Only report late.* Fastest on every page, but the usual "click, spinner, modal" needs a second call.
  - *Keep the wait and change the target.* A click would take 100 ms more on every page, about 2 s in the 10-round task, whose target is 1.45 s.
  - *Refuse the next action when an unannounced modal is open.* Safest, but it breaks scripts that already know the modal. A covered target is refused today, and the new text says why.
  - Undo: set `unseen: true` for every action in `runActionBody` (`mcp/phase-two-tools.ts`).
- **Tabs and requests that come after the receipt are told the same way**, because the pause had caught them too. A late navigation is not named: the next receipt gives the new `url`, and old refs are refused.
- **A JavaScript dialog that no result has reported refuses the next page tool once** (`ELEMENT_NOT_ACTIONABLE`). Such a page answers nothing, so the tool would hang. The pause had caught dialogs that open within 100 ms.
- **A page that changes on a click still costs up to 100 ms.** The click target holds for the quiz site, as the specification defines it, not for every page. Alternative: a shorter time, which reports more modals late.
- **The watcher stays in the page as long as its document**, also after the Person takes over: one MutationObserver and five passive listeners. The page cannot reach it. Alternative: remove it at take-over.
- **No performance target was changed.** See the figures for what stays out of reach.
