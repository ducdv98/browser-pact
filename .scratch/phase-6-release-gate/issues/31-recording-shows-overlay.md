# 31: A recording shows the page and not the overlay

**What to build:** The first picture of a recording and the pictures after it show neither the edge light, the dots nor the Dock, unless the Person moves the mouse.

**Blocked by:** None

**Status:** resolved

**What is known:** Found by ticket 11.

- [x] The first frame shows no overlay: `tests/e2e/record-first-frame.test.ts`, by the pixels of the stored frames, static page, changing page and a tab behind another, `live` true and false
- [x] The Dock does not appear while the Person's mouse rests on the page: the last test of the same file
- [x] The page itself is not lost from the start of the recording: the first test checks that a started recording has a frame, that it shows the page as it was at the start, and that the last frame shows a later change
- [x] Each fix starts with a failing test: the tests of the static page, the changing page and the Dock failed on the old code, the first two with the overlay in the stored frame at start 1. For the tab behind another, a probe of the same steps showed the overlay in 3 of 5 starts before its fix

## Causes

Measured in Chromium 161, headless, on Linux.

**First frame.** `Page.startScreencast` sends at once what the page showed last. The overlay was hidden only after that. The `timestamp` of a frame is the time when Chrome took it; the frame arrives 10 to 150 ms later, and frames can arrive in another order than they were taken. A frame with the overlay can therefore arrive after the page is hidden, which is why "keep only the last frame before the change" and "start again after it" failed. With the overlay hidden and painted first, no frame showed it. Chrome does not draw a tab behind another, so there the wait for the paint ends after 500 ms without a paint, and the overlay was still in the first frame.

**Dock.** The event is `pointerover`, without a `pointermove`. In the test it came each time the shield returned after a click of the Agent, at the place of that click, and not when a box appeared under the mouse, because the shield covers the page.

## What changed

- `mcp/record-tool.ts`: wait for the turn in the Space's queue, hide the overlay and wait for the paint, start the screencast, wait for the first frame (at most 2 s). `Page.stopScreencast` is the command that waits in the queue, so a paused start still shows no REC mark. The `ready` flag of `record.state` had no more use and is gone.
- `extension/src/background/record-mode.ts`: when the page did not paint in time, `Page.captureScreenshot` makes Chrome draw it once before the screencast starts. The picture is not used.
- `extension/src/overlay.ts`: `mouseMoved` shows the Dock only for a `pointermove` to another place on the screen.
- The demo video of ticket 12 starts its own screencast (`tests/e2e/demo-video.ts`), shows the overlay on purpose and uses neither the record tool nor the recording mode.

## Decisions for the owner to review

- **`browser_record start` answers after the first frame**, usually 50 to 150 ms later than before. Alternative: answer at once; then a recording of a static page that is stopped at once is empty. To undo: remove the wait for `firstFrame`.
- **The first event of the mouse on a new page does not show the Dock, the next movement does.** Chrome gives no way to tell a mouse that rests there from one that just came. To undo: show the Dock when `mousePlace` is not set.

## Left open

- Not tested: a window covered by another one on Wayland or macOS. The code treats it as the tab behind another. While a JavaScript dialog is open the page cannot draw, so the overlay can be in the first frame.
- Frames that arrive in the wrong order are stored in that order, so for a moment a recording can show an older picture after a newer one. Seen in the measurements, not changed here.

## Tests run

On this machine, Chromium 161, Linux headless. The review by Codex did not happen (out of credits); the ticket agent reviewed the diff.

- Passed: `record-first-frame`, `record`, `record-start-restart`, `phase-four-connection-loss`, `demo-video`, `dock-persistence`, `screenshot-settle`, and all unit test files. Before the fix for the tab behind another, 40 starts on each of the static and the changing page also passed, with two processes loading the CPU.
- `panel` failed once in "shows the live Repro, Network and Console": it read `report.md` while the file was still empty. That part comes before any recording. Six runs of this test alone passed afterwards. The race is not fixed here.
- `e2e-ci` (unit) failed once while the machine was loaded, and passed alone and in the last full unit run.
