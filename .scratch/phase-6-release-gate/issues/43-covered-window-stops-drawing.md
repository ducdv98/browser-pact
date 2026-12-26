# 43: A covered window keeps giving pictures on X11

**What to build:** The Overview shows a preview of a Space window that others cover, and `browser_screenshot` works there, on a Linux desktop with X11 too.

**Blocked by:** None

**Status:** resolved

**Where it comes from:** hosted run 51734100345 on 4c7f994, `overview` with openbox: no preview within 5 s.

- [x] The cause is known and measured
- [x] The extension no longer makes it likely
- [x] A test fails without the fix; no test is skipped or loosened
- [x] The hosted runs of ticket 01 pass with it (three clean runs on c5c37ab)

## Cause

Chrome on X11 can stop drawing a covered window. `Page.captureScreenshot` then never answers for it, until the window comes to the front. The page still counts as visible and still gets its animation frames. It happens in Chrome without the extension too, more often when the page draws all the time, and our dots did that: 30 pictures a second over the whole page, in windows that nobody sees.

Local measurements with openbox, Chromium 161, no GPU, five covered windows for each browser:

| What | Windows that gave no picture |
| --- | --- |
| Chrome alone | 1 of 190 |
| Chrome alone, page with an endless animation | 8 of 85 |
| Space windows, as before | 17 of 110 |
| Space windows, dots drawn once and then still | 2 of 120 |
| Space windows without the dots | 0 of 120 |
| Space windows with the fix | 1 of 320 |

On hosted machines (probe 51744443341), 4 captures of 221 with openbox did not come within 0.8 s, and none of 1011 on the other Linux setups.

Nothing but raising the window frees it. On 39 such windows none of these helped: a resize, a move, attaching the debugger again, a tab group, a zoom, a background tab, another active tab and back, taking the focus away. The size and place of the window, the focus emulation, a later attach and the other commands at the start made no difference.

## Decisions for the owner to review

- **The dots and the resting cursor move only in the browser window that was last in front.** In the others they stand still; the red edge, the cursor's moves, its trail and the ripples go on. So a Space beside the window you work in looks calmer than before. It also saves the processor time of a full-page drawing for each Space. Alternative: keep them moving everywhere, and lose previews and screenshots in X11 sessions. Undo: `front` in `agent-field.ts` and `agent-cursor.ts`.
- **A window that Chrome stopped drawing is not raised by the extension**, because that would take the Person's focus. The rest is a known limitation in the specification.
