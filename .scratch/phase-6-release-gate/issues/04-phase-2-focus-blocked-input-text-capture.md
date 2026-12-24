# 04: Phase 2 follow-ups: focus, blocked input, `waitForText` and capture

**What to build:** An Agent's text goes into the intended field, a blocked click is judged correctly, `waitForText` reports only text its action caused, and full-page screenshots have the specified size. Check the remaining items under "Follow-up items" in the Phase 2 spec, give each a verdict, and fix those still open.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] Each item has one verdict in the Phase 2 spec, as in ticket 03. The preview for unowned Spaces was judged from the code only
- [x] Focus is checked again after a field is cleared and before text goes in; if it moved, the Agent gets an interruption. `navigate-input`: "text goes only into the field that was cleared for it"; `pause`: "a pause after the clearing does not make the field with the focus the right one"
- [x] Scrollbars and borders are left out of blocked-input judgement. `input-blocked`: "reports Chrome's HTTP sign-in dialog..." (border, top document and frame), "a click on a scrollbar is no lost click"
- [x] `waitForText` ignores text that was on the page before the action. `results`: "waitForText waits for visible text that the action brings, also where the same text was before"
- [x] Code, test and Technical specification agree on the full-page screenshot size; the owner approves any change to the specification. The code now does what the specification said, so that sentence is unchanged. `screenshot-settle`: "a full-page image has the whole document, with what lies outside the body"
- [x] Device emulation is lifted and applied again across Take over and Give back during a capture. Was so already. `emulation`: "a capture in flight does not keep device emulation from the Agent or leave it to the Person"
- [x] A timeout or blocked input after an earlier batch of the same call does not say that a retry is safe. `input-deadline` (unit) and `take-over`: "typing that Chrome held up after the click on its field does not say that nothing was sent"
- [x] With two calls at once, no text goes into the field of the other call (from the independent review). `navigate-input`: "text does not go to the field of another action that clicked in between"; see the comments for the original sequence
- [x] Each fix starts with a failing test at the highest existing seam. Exceptions are in the comments

**Note:** Changes the same input code as ticket 03. Do the two one after the other.

## Decisions for the owner to review

1. **A click in between makes the first of two typing calls fail** with `ELEMENT_NOT_ACTIONABLE`; nothing is typed. Alternative: hold back all other calls from the click to the text, so that both succeed. That needs a new kind of place in the queue. Undo: `typing` in `input.batch`.
2. **`waitForText` counts only text that can be seen**, as the specification says; before, it also counted hidden text and scripts, and missed text that was made visible and text in same-origin iframes. Text with opacity 0 still counts. In a new document all text counts as new. Alternative there: compare with the old page, which gave a TIMEOUT for text that is plainly there. Undo: `countText` in `mcp/page-scripts.ts`, `appeared` in `mcp/page-watch.ts`.
3. **A full-page image is as large as the document**, so it can be wider than before, and narrower by the width of a scrollbar. Undo: `clip` in `capture.ts`.
4. **Input that the Broker never answered for is `INPUT_INTERRUPTED`**, not `TIMEOUT`, because nobody knows whether it went out. Undo: `unanswered` in `mcp/engine.ts`.
5. **Limit, in the specification:** text that the page replaces with the same text within one task is not seen as new, so the wait ends with TIMEOUT. The other way round, a page that only draws itself again would count as success.
6. **A press on a border or scrollbar while a Chrome dialog is open is reported as done**, because the specification leaves these places out. In Chromium 1260 on Linux such a press does reach the page, so it could be judged too. Undo: `besideContent` in `hit` of `overlay-gate.ts`.

## Comments

- The emulation test passed on the code as it was. With the wait for captures taken out of `detach` it fails, because the capture is then cut off.
- The border check in the sign-in test and the scrollbar test: the first was seen to fail with its code taken out, the second before the fix.
- The unit tests in `input-deadline` were written together with their fix. The end-to-end tests of the same wording failed first.
- The scrollbar test first failed in 3 of 5 and then 4 of 11 runs, because the page did not scroll. That is Chrome: when a click on the page's scrollbar follows one on another scrollbar at once, the page scrolled in 8 of 25 tries of the Agent and in 0 of 25 without the input gate; 400 ms later in 25 of 25, both ways. The test now clicks the page's scrollbar first.
- The review's sequence, `type #editor "aaaa"` and 0 to 79 ms later `type #other "bbbb"`, 80 times on the fixed code: every answer matched the page. 18 times both typed, 45 times the check after the click refused the first call, 17 times the new check did.
