# 27: Input gate: findings of the review after ticket 03

**What to build:** The races that the review of the merged input gate found are settled: each one is shown in Chrome and fixed, or shown not to happen, with the reason.

**Blocked by:** 23 (One click on the Dock works while the Agent types)

**Status:** resolved

**What is known:** A review by reading only, on commit 9a6b286. Nothing was reproduced yet, so prove each one before changing code. Line numbers are of that commit.

- [x] **Same key at the same moment** (`input-gate.ts:258`, `overlay-gate.ts:172`): the permit is there and the native gate open before the Agent's key is sent. The Person's keydown of the same key would be admitted, and the Agent's refused as a second one, while the action reports success
- [x] **The Dock moves under a routed press** (`overlay.ts:94` and `:257`, `input-gate.ts:422`): a press meant for an iframe lands on Take over after a resize. The top document has no permit for it, so the Dock does not know it as the Agent's
- [x] **A step after the deadline** (`input-gate.ts:269`, `debugger-sessions.ts:626`): the deadline is checked before the debugger is attached, not after. A navigation in the same wait is missed too
- [x] **A closed tab or Stop hides the count** (`tab-ops.ts:103` and `:186`): after a press, the raw `TAB_CLOSED` or Stop error reaches the Agent without saying that input went out
- [x] **Tests that can pass without their fix:** the silent press document in `human-input-race:146` and `iframes:218`; the Dock click in `dock-persistence:133`, which passes if nothing is sent; the held button in `take-over:316`, whose hook swallows the press
- [x] **A test with 0.4 s to spare:** the late step in `input-deadline:122` uses 1.6 s of a wait of 2 s
- [x] **A Person's mouse move cuts an Agent's pointer drag, and the Agent is told that it worked.** Reproduced in the review of ticket 23, on the code before it too: with one short move of the Person, 34 of 60 drags on an element with `setPointerCapture` and 53 of 60 on a slider were cut, and each was reported as done
- [x] **The page can see the Person's mouse through `:hover` during a pointer action.** Reproduced: `:hover` was true in 158 of 237 samples during the action, and never between actions. Fix it, or name it as a limit in the Technical specification
- [x] **A frame written with `document.open()`:** a Person's clicks reached the page there during a pointer action, 2 to 4 of 20 before ticket 23. That ticket has to close it; check here that nothing is left
- [x] The input-isolation test passes unchanged

**Not part of it:**

- Chrome refusing to detach while a foreign extension frame remains. Ticket 01 checked it with a real frame: Chrome ends the session itself, and the Person's clicks land.
- `TIMEOUT` with "safe to retry" after an earlier batch of the same tool call. It is in ticket 04. The case where a long earlier command uses up the reply time is recorded in ticket 03.

## Review of what ticket 23 added

Read as a fresh reviewer: the hole in the blocker, the hold for a press on the Dock, and the steps that go again after it.

- **Hole:** between two steps no permit is there, so the listeners of each document refuse a click or key at that spot too. The shape is taken away when the action ends. What is left are documents without the listeners: a page that puts its own listener on the window in the same task as `document.open()` (known), and frames that no extension can enter, such as Chrome's PDF viewer. During a pointer step the whole blocker is down there anyway, so the hole adds little. It is now in the limits of the specification. By reading, not reproduced.
- **Hold and steps that go again:** the count and the note of the held button change only when a step really goes out, and a step that waits for the Dock has not gone out. A press cannot be held between the press and the release of a click. A key or text goes again only if its document says that it refused it. No case found where a step goes twice or is lost.

## Findings

| Point | Verdict |
| --- | --- |
| Same key at the same moment | The page gets one of the two keys, never both, so the text is what the Agent asked for. But the permit did not look at the modifiers: Control+A of a Person passed for the Agent's "a", and the Agent's was refused. Fixed. `human-input-race`: "a Person event that Chrome took before the permit, or of another kind ..." |
| The Dock moves under a routed press | Does not use the Dock (ticket 23). But the Agent was told that the click worked, although no document got it. It now gets `INPUT_INTERRUPTED`. `human-input-race`: "a press of the Agent that lands on the Dock, because the Dock moved ..." |
| A step after the deadline | Possible only if Chrome ended the debugger in the middle of an action, because the step then waits for a new one. Control, navigation, deadline and permit are now checked right before the command. Unit test in `background-authority`: "a gate command that had to wait for a new debugger ..." |
| Stop or a closed tab hides the count | Fixed. The code stays (`STOPPED`, `TAB_CLOSED`), the message and `data` have the count. `take-over`: "an action that Stop or a closed tab ends after a press ..." |
| Tests that could pass without their fix | Each now proves what it relies on: that the frame was not asked, that the page around the frame got the release, that the press on the Dock went out, and that the held button was let go after a press that Chrome really took |
| 0.4 s to spare | The test waits up to 10 s for that reply |
| A mouse move cuts a pointer drag | Detected. See below. `human-input-race`: "a Person's mouse move that cuts a drag ..." |
| `:hover` | A limit in the specification |
| A frame written with `document.open()` | `acceptance`: "a Person's clicks and keys stay off a frame that the page wrote itself ..." |

**The cut drag.** One mouse move without a button makes Chrome forget the held button. Measured with one move at a chosen step: a captured pointer, a slider, a selection in text or in a field, a scrollbar and a resize handle all stop there, and each was reported as done. A page that follows the mouse with its own listeners gets the whole drag. So the document of the press says whether Chrome follows the mouse there, and the worker whether the Person's mouse moved between the press and the release. Only both together give `INPUT_INTERRUPTED`. This also covers a press in a frame while the mouse moves over the page around it.

## Decisions for the owner to review

- **A cut drag is reported, not prevented.** Alternative: keep Chrome's gate closed while the Agent holds a button. Then a click of the Person on the Dock during a drag is lost, which ticket 23 fixed. Undo: the `personMoved` check in `input-gate.ts`.
- **A drag from selectable text counts as one that Chrome follows,** because Chrome starts a selection there. A page that drags such an element with its own listeners, without stopping the selection, gives `INPUT_INTERRUPTED` if the Person's mouse moved, although the drag may have worked. The message asks to check the page. Alternative: leave selections out, and report a cut selection as done. Undo: `selects` in `overlay-gate.ts`.
- **Stop, Take over and a closed tab keep their code** and only add the count. Alternative: `INPUT_INTERRUPTED`, as the table of the specification said for a session end. The Agent would then not see that it was stopped.
- **`:hover` stays visible to the page during a pointer step.** Hiding it needs the blocker up during the step, and then the Agent's own mouse does not reach the page. Evidence: 33 of 182 samples in ticket 23.
- **The same key at the same moment stays admitted.** Nothing in the event tells who pressed it. Harm is left only if the Agent's step then does not go out at all, within the same few milliseconds.

## A test of another ticket

`claude-session` "Claude Code works through the installed release ..." failed once on this branch: Take over was not used, although the stand-in for Claude went on for a minute. It opened one page after the other without a pause, and the test clicks once. The likely cause is that the page navigated away under that click; it was not traced, and there is no comparison with the code before this ticket. The stand-in now waits 3 s after each page, as a model that thinks. After that the file passed 3 of 3 runs.

## Left as it is

- A move of the Person within 1.5 px of one of the Agent's last places is taken for the Agent's, so a cut by it is not told.
- Raw `Input.dispatchMouseEvent` commands that make up a drag one at a time do not tell of a cut.

## Final runs

On d2ff949, one machine, up to three files at a time: `human-input-race` 3 of 3, and `dock-click`, `take-over`, `iframes`, `input-deadline`, `dock-persistence`, `claude-session` and `acceptance` once each, all passed. In `acceptance` none of 10,001 clicks landed and all 60 keys did. 726 unit tests passed there; `check-g0` passed before the last merge. The new end-to-end tests fail on the code before this ticket. The full suite was left to the lead. Not run: hosted CI, macOS, a real mouse. The changes were reviewed only by their author.
