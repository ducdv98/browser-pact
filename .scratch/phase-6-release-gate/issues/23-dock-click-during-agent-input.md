# 23: One click on the Dock works while the Agent types

**What to build:** A Person who clicks Take over, Pause or Stop in the Dock while the Agent is in the middle of an action gets it on the first click. The Technical specification says that the Shield "exempts the dock, so Take over is always clickable".

**Blocked by:** 03 (Phase 2 follow-ups: permits, deadlines, routing and races)

**Status:** resolved (one box stays open as an accepted limit, for the owner to review: a click can be lost during a native drag, or on a page that is frozen for more than about a second)

**What is known:** Chrome's native gate is closed between the steps of an action, so Chrome drops the Person's mouse input before the page sees it. Measured on 3cabe02 while `browser_type` typed 208 characters with `slowly`: it took 5 to 70 clicks (0.7 to 4.9 s) until Take over worked. In hosted run 51071981253 no click got through in about 10 s, and the test in `take-over` failed once. The shortcut is not affected.

- [ ] While an action runs, the first ordinary click of a Person (move to the button, press, release within a normal time) on each Dock button works, on a slow machine too
- [x] The same holds for the grip and the tucked tab, or the ticket says why not
- [x] A Person whose pointer rests on or moves over the Dock cannot stall the Agent without end
- [x] The Person's input still does not reach the page: the input-isolation test passes unchanged, and none of the Agent's keys is lost
- [x] The Agent cannot press the Dock, and a page cannot cause a hold
- [x] The test in `take-over` needs one click, not many, and does not fail in 30 runs in a row
- [x] The Technical specification describes the behaviour

**Final runs:** after the merge of tickets 27, 29, 33, 34 and 36, on 730a7be: "one click works on the Dock while the Agent drags" and "... drags in a frame" passed 40 of 40 times each, three at a time beside three busy loops (load about 10 to 14 on four cores), where a click was lost before. On 2df6fb1, which changes only one test: the whole `dock-click` file passed 10 of 10 times, up to three at a time, then `take-over`, `kept-page`, `pause`, `written-page` and `acceptance` once each, and 727 unit tests without `check-g0`. No port clash came back.

On 730a7be the whole file failed in both runs that got that far, before the series was stopped: "a press on the Dock during an action counts once ..." still expected Pause to end the action, but since ticket 29 the action goes on at Resume. The test now expects the whole text after Resume, as the other Dock tests do.

Not run: `check-g0` and the other end-to-end files on this code (all 45 passed on 9c5b6e4), hosted CI, macOS, a real mouse. The changes after 6b9ef2e have had no independent review that is recorded here.

**The open box:** proven for typing, clicks, pointer drags and scrolls, and on a slow page. A press that falls into a running native drag (HTML drag and drop) is still lost, because Chrome itself drops it. A drag waits for a mouse that has just come to the Dock, which makes this rare. The clicks that were lost during pointer drags had two causes, both found in traces and fixed (see "Defects found and fixed on the way"). A page that stands still for more than about 1 s can still lose one (see "Left as it is"). Whether that is enough to close the ticket is for the lead or the owner.

## Measured

On an idle machine unless noted: the first click of a Person that worked, with 25 mouse moves of 12 ms before it (the scroll count before the change was not taken).

| The Agent | Before (9a6b286) | After |
| --- | --- | --- |
| types slowly | 0 of 8 (3 to 16 clicks needed) | 10 of 10 |
| clicks | 6 of 8 | 5 of 5 in every run of the test |
| drags with the pointer | 1 of 8 | 10 of 10 |
| drags natively | 3 of 8 | see "Left as it is" |
| scrolls | not measured | 10 of 10 |

Moves before the click made no difference before the change: the gate was closed for 70% of the time while the Agent typed.

With a Person who moves the mouse all the time over the page:

| | Before | After |
| --- | --- | --- |
| Scrolls that moved the page | 20 of 44 | 44 of 44 |
| Native drags reported as done that did not drop | 5 of 25 | 0 of 25 (4 of them `INPUT_INTERRUPTED`) |
| The same, with the mouse going to the Dock | 7 of 40 | 0 of 320 (5 of them `INPUT_INTERRUPTED`) |
| `browser_type` with an unconfirmed click, Person clicking the page | 2 of 90 | 1 of 90 |

## Approach

The native gate opens whenever no permit is there: between two steps the Shield refuses all input anyway, as between two actions. For that the blocker of the top document is up between pointer steps, also over all frames. So the overlay sees the Person's mouse come to the Dock. From then on the gate stays open until the mouse leaves, and the Agent goes on. It waits only while a Dock button is pressed, for 1 s at most in a burst. For keys the blocker stays up, so a Person is kept off the page better than before while the Agent types.

Compared with:

- **Pause the Agent while the mouse is near or over the Dock.** A resting mouse would stall the Agent, and after the limit its click would be lost again. Kept only for the press itself, and before a drag.
- **Open the gate for a short time every now and then.** It costs time in every action, and a press still falls into the closed part.
- **Leave the gate open for the whole action.** Then a Person's key could always pass for the Agent's.

An independent review found that in a pointer action the open gate had only the listeners of each frame behind it, and that a page removes those with `document.open()`: 13 to 20 of 20 clicks of a Person reached such a frame (2 to 4 before this ticket). Compared for that:

- **The blocker up between the steps** (chosen). It does not depend on the page and covers every frame. Its two messages per step go together with the permit and its end, because on a slow page each wait of its own kept the gate closed so long that the mouse was missed. Pages with cross-site frames pay two paints per opening.
- **Open the gate only for a mouse on or near the Dock.** With the gate closed nobody sees the mouse come, so a click during one long action is lost again.
- **Keep the blocker down while the Agent holds a button.** Then a Person's click on the Dock during a pointer drag is mostly lost again. See the hole below.
- **Only add the listeners again.** The overlay sees `document.open()` a little later, so it is not enough alone. Done as well, for the time of a step and for keys, which no blocker stops.

What the overlay sees with the gate closed: nothing. A fast click without a move before it works if the mouse was seen on the Dock before, also before the action began, and also after the Agent used its pointer (`dock-click`: "a mouse that rests on the Dock presses it without a new move ..."). The hold counts against the deadline of the burst; the Agent gets the same results as before.

**The hole.** A second review found that a page which asks on its own time what is under the pointer (a list sorted by dragging) got the overlay between two steps: 13 of 40 such drags went wrong. The same probe again, 40 drags each with a list that looks every 50 ms: before the hole 32 did not get the item to the end, and in 9 of them it did not move at all; without this ticket 12, all one place short; with the hole 4, all one place short, and 5 of 20 in a later run. One place short means that the timer did not fall between the last move and the release. With the hole, no look found the overlay. The blocker now has a hole of 4 by 4 px at the Agent's pointer. There, only the listeners keep the Person's input off the page. A page that looks at another place than the pointer still finds the overlay between two steps.

**Following the mouse.** Chrome drops moves at a closed gate, and a mouse that has stopped sends no more. Traces of failing runs of `dock-click` showed it: the last move that the overlay saw was still on its way (944,671; the button is at 1018,725), the rest fell between two openings, and the click was lost. So an opening now lasts while the Person's mouse is moving, for 1 s at most in a burst.

## Proof

| Box | Test |
| --- | --- |
| First click on each button, also on a slow page | `dock-click`: "one click works on ..." |
| Tucked tab | `dock-click`: "one click brings a tucked Dock back while the Agent types, and no key is lost". The grip cannot be used during an action, as before: such a drag leaves the Dock on its way, and needs the mouse for longer than the hold |
| No stall | `dock-click`: "a mouse on the Dock does not stop the Agent, and what the Person does there stays off the page" |
| Input isolation | `acceptance`, unchanged: 0 of 10,001 clicks landed and all 60 keys did. New there: "a Person's clicks and keys stay off a frame that the page wrote itself, while the Agent uses its pointer", which fails on the code before this ticket too |
| Agent and page | `dock-click`: "neither the page nor the Agent can hold the input gate open through the Dock"; `dock-persistence` |
| Pages that look on their own time | `dock-click`: "a page that looks under the Agent's pointer on its own time finds its own elements" (hover, click, drag), "a list that a timer sorts finds its items during the Agent's drag" |
| A frame that loads during the action | `dock-click`: "one click works on the Dock after a frame of the page has loaded during the action" |
| 30 runs | `take-over`: "a click on the Dock while the Agent types gives USER_IN_CONTROL", one click, 30 of 30, three files at a time |

`dock-click` was run on the old code too: 11 of its first 12 tests failed there, for the expected reason. Only the one about a mouse that rests on the Dock passed.

## Defects found and fixed on the way

- A wheel of the Agent was refused by the Shield when the page handled it after Chrome had answered (`results`: "a wheel scrolls the page although a Person moves the mouse all the time"). It was there before.
- A Person's mouse move between the Agent's press and the start of a native drag kept the drag from starting, and the Agent was told that it worked. It now gets `INPUT_INTERRUPTED` (`dock-click`: "a Person at the Dock during a drag leaves the Agent's drag whole").
- A native drag could be reported as done although the page did not get the drop. It now gets `INPUT_INTERRUPTED` (`dock-click`: "a native drag keeps its gate closed until the drop, and tells when the page did not get the drop").
- The page could see the Person's mouse on the Dock, and a wheel there scrolled it. Not any more while an action runs.
- A move of the Agent that the page handled only after the next step had begun was taken for the Person's mouse. The overlay then thought that this mouse had left the Dock, the gate closed, and the click was lost. The overlay now knows the last five places of the Agent's pointer, in frames too.
- While a Person typed with the mouse on the Dock, one key of the Agent could get lost without an error. Chrome took its answer to the Person's key for the answer to the Agent's, the permit ended, and the page got the Agent's key after that (seen in a trace). A permit now waits up to 250 ms for the Agent's key if another key came in the last 500 ms. After that, 91 texts of 78 keys were typed whole during a flood of a Person's keys; two calls failed with `INPUT_INTERRUPTED` because the flood met their first click.
- While the Agent held its button in a frame of the same process, Chrome sent the Person's release to that frame, and the click on the Dock was lost (seen in a trace of both documents, each time; not in a cross-site frame or in the top document). A press on a Dock button now counts after 300 ms without a release (`dock-click`: "... which gets the Person's release", "a press on the Dock during an action counts once ..."; both fail without it).
- A page that stood still for about 280 ms while the mouse was on its way looked like a mouse at rest, and the gate closed 43 ms before the press (seen in a trace). The worker now has the page paint once before it takes the mouse for still (`dock-click`: "one click works on the Dock when the page stands still while the mouse is on its way", which failed 3 of 3 without it).
- A frame that navigated during an action kept the gate closed for the rest of it. It now opens again when the overlay of the new document answers.
- With the gate open between steps, a flood of clicks on the page reached the overlay and cost the Agent its next step: `acceptance` failed in 3 of 5 runs ("The page did not answer the overlay request"), without a click on the page. For 150 ms after a press beside the Dock the gate now stays closed between steps, and the overlay does no hit test for places outside the Dock's box.

## Cost

Median of 8 actions in ms, now and before this ticket, on the same machine: drag 797 and 933, native drag 380 and 521, click 351 and 451, humanlike click 743 and 908. With a cross-site frame: 1191 and 1383, 600 and 782, 436 and 550, 1060 and 1018. The load differed between the two runs, so this shows only that the actions did not become much slower. The second review saw every pair with a cross-site frame slower, also under load. A comparison on a quiet machine is still to be done.

## Decisions for the owner to review

- **The native gate is open between two steps**, where it was closed. Alternative: closed, with a pause when the mouse nears the Dock, which cannot see the mouse come. Undo: the `gap` reason in `input-gate.ts`.
- **The test "cleanup after Take over does not open the input gate of the next action" was changed.** It expected exactly 82 changes of the gate. The gate now also opens between steps, on its page at most every 100 ms, so the number depends on the time. The test now demands at least 82 changes that alternate without exception, the first a closing and the last an opening. A stray opening still breaks it: tried with one added opening.
- **For 1 s after a key of the Person the gate closes around permits again**, also with the mouse on the Dock. A click in that second can be lost. Alternative: keep it open, and accept that the same key at the same moment passes for the Agent's more easily. Undo: `TYPING_MS` in `overlay-channel.ts`.
- **A drag waits up to 1 s before its press** for a mouse that has just come to the Dock or is still moving. A Person who keeps the mouse moving over the page makes each drag up to 1 s slower.
- **A Person who keeps the mouse moving over the page makes each action up to 1 s slower**, not only drags, because the gate stays open to follow the mouse to the Dock. Undo or change: `MOUSE_FOLLOW_MS` in `input-gate.ts`.
- **At the Agent's pointer the blocker has a hole.** In a frame whose listeners the page has just removed, a Person's click on exactly that spot between two steps can reach the page. Undo or change: `HOLE_PX` in `overlay-gate.ts`.
- **The page does not see the Person's mouse on the Dock while an action runs.** Before, it could.
- **For 150 ms after a press beside the Dock the gate does not open between steps.** Undo or change: `PRESSING_MS` in `overlay-channel.ts`.
- **During an action a Dock button that is held for 300 ms acts before it is let go, also Stop.** Sliding off after that no longer cancels it. Undo or change: `RELEASE_WAIT_MS` in `dock-pointer.ts`.
- **While the Agent holds its button in a frame of the same process, sliding off the Dock button is not seen**, also within the 300 ms: the moves go to that frame too. The press then counts.
- **One check about a held button was replaced.** In "a mouse on the Dock does not stop the Agent ..." a Person held Take over without end, and the Agent had to finish its text at most 1.5 s late ("A held button should hold the Agent up for a second at most"). Such a press now takes effect after 300 ms, so the Agent does not finish. "a press on the Dock during an action counts once ..." demands more of the same input: the held button acts, its late release does nothing, the next click is a new one, and a press that slides off lets the Agent finish its text. That a held button cannot stall the Agent follows from it, because the hold ends when the button acts.
- **A press on the Dock holds the Agent for 1 s at most in a burst.** Undo or change: `DOCK_HOLD_MS`.

## Left as it is

- Chrome drops every press in the middle of a native drag (measured with a drag kept running). A drag therefore waits up to 1 s before its press for a mouse that has just come to the Dock, but a press that falls into a running one is lost.
- The Person's mouse of all these tests comes through DevTools. No test used a real mouse.
- **A page that stands still for longer than the gate follows the mouse.** The gate waits for the page's waiting moves, but for 1 s at most in an action, together with the time that it followed the mouse. If the page stands still for longer, or before it has shown any move of the mouse, a mouse that stops on the Dock is still missed until its next move.
- A mouse that crosses the page and stops on the Dock within one single step of the Agent, or that is seen only after 1 s of following is used up in that action, is still missed until its next move. A step lasts that long only on an overloaded machine.
- While the Person's mouse is on the Dock the gate is open during the Agent's steps too. Then only the listeners keep a click beside the Dock off the page, until the overlay has told that the mouse left.
- Keys in a frame that the page wrote itself: a listener that the page puts on the window in the same moment as `document.open()` comes before the Shield's.
- That a late `mouse-in-frame` message does not hide a newer place of the mouse has no test of its own.
- On a busy machine Chrome can merge a single move of the Person's mouse with the Agent's own, or drop it while the gate is closed. The overlay then learns only from the next move that the mouse came or left. Until then the gate can stay open; the Shield still refuses all input to the page. A test that sent one single move into a frame failed because of this and now moves as a hand does.
- `burst` in `input-gate.ts` has become long. Splitting it is left for later.
- On X11 a drag in a window without the focus first waits up to about 0.5 s for the focus (`keepFocusThroughPress`), with the gate closed. A mouse that comes to the Dock in that time is seen only later. The wait counts towards the 1 s of the hold.
- A touch or pen that comes down on the Dock without a move before it can be lost during an action.
- Seen before the change too: a Person's press on the page's own scrollbar scrolls the page although the Agent drives, also between actions. A scrollbar inside the page moved only while an action ran.
- If Chrome replaces the debugger session in the middle of an action, the rest of it runs with the native gate open and only the Shield. It was so before.

## Notes for other tickets

- **27, same key at the same moment:** while the Person's mouse is on the Dock, the gate is open from the permit on, not only from the step on. Only the first key of a Person can meet this; see `TYPING_MS`. A raw key event without `key` accepts any key.
- **27, a Person's mouse move cuts the Agent's pointer drag:** this ticket makes it more frequent, because the gate now lets such moves in between the steps. With one short move, 34 of 60 slider drags were cut and reported as done before this ticket, and 51 of 60 now (a range input: 53 and 58).
- **27, `:hover` shows the page where the Person's mouse is:** less than before, in 33 of 182 samples during a pointer action (158 of 237 before this ticket), because the blocker is up between the steps.
- **27, the Dock moves under a routed press:** the worker now tells the top document where each pointer step goes (`agent-point`), and the Dock refuses a press there during an action, whoever has the permit. `dock-click` tests an Agent's click on the Dock over a frame, not the move in between.
- **04:** bursts of keys no longer make the blocker inert (`keys` in `gate-arm`). A test that counts `Input.setIgnoreInputEvents` must expect the changes between steps.
- **25:** the 25 ms before each key in `browser_type` with `slowly` is no longer needed to let the Person in. Without any pause the gate is still open between steps, but for less of the time, so run `dock-click` after a change. The pauses in `drag-paths.ts` also give the page time to start a native drag.
