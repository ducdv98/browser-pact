# 25: Tool calls do not wait longer than they need

**What to build:** Click, type and screenshot meet their performance targets, or the targets and the rules that make them impossible are brought into agreement.

**Blocked by:** 03 (Phase 2 follow-ups), 07 (Scripted benchmark), 24 (The agent field is cheap without WebGL)

**Status:** ready-for-agent

**What is known:** Found by ticket 07. In `mcp/phase-two-tools.ts`, `browser_click` always waits 60 ms and then 100 ms, `browser_type` 100 ms, and `browser_screenshot` waits for 120 ms without page changes. The click target is 30 ms. The 100 ms wait serves the rule that an HTML modal is reported if it opens within 100 ms after the action, so the Technical specification contradicts its own target.

- [x] Each fixed pause is removed, shortened or replaced by an event, or the ticket says what it protects (table below)
- [x] The modal rule and the click target in the Technical specification agree; the choice is listed for the owner ("Page reaction" and `modal` in the Technical specification; first decision below)
- [x] No test is loosened (no assertion was removed or changed; new: `tests/e2e/results.test.ts`, "a receipt waits for a page that reacts, and what opens later is told with the next result", and a quiet page changed by a tool in `tests/e2e/screenshot-settle.test.ts`)
- [ ] The benchmark's figures before and after are recorded

## What the pauses protected, and what replaced them

All four came with the first version of these tools; no commit or test gave a reason.

| Pause | Protected | Now |
| --- | --- | --- |
| Click, 60 ms | A control that shows its new state late (`aria-expanded` and so on) | Up to 60 ms, only while a control with an ARIA state has not changed it. Clicks in iframes keep the pause |
| Click and type, 100 ms | Modals, requests, navigation and tabs that begin after the input | Nothing if the page shows no reaction; otherwise up to 100 ms after the input or the last request. Navigation is told by Chrome's own events |
| Screenshot, 120 ms | A picture taken in the middle of a change | The same 120 ms, but counted from the last change, request or tool, so a quiet page has already served it |

Other time removed: a click made 15 requests one after the other and now makes 9 in 4 rounds (before the action, the check of the target, the input, the reaction); a snapshot sends its 5 reads together and one less; the extension looks at the tab 3 times per command instead of 5; an image is sent back before the overlay is shown again.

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
