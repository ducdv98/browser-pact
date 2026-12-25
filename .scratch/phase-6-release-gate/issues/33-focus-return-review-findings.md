# 33: The focus is given back only when an Agent's press took it

**What to build:** On Linux, a Person who moves the focus on purpose keeps it where they put it, and their keys never go to a window that they left.

**Blocked by:** 30 (merged)

**Status:** resolved (three boxes stay open as accepted limits, for the owner to review: both cases are fixed for a move between two presses, but one at the very moment of a press can still be undone)

**What is known:** Found by the independent review of ticket 30, on openbox, compared with the code before it. The code is `keepFocusThroughPress` and `giveBack` in `extension/src/background/focus-client.ts`. Returning the focus after a single press works.

- [ ] **A Person's keys do not land in a window that they left.** While the Agent clicked about every 85 ms, the Person went from their browser window to another program on X11. The focus "returned" to the browser window, and 13 or 14 of 15 letters meant for the other program landed in the Person's own web page (4 of 4 runs). Before ticket 30 they were lost, but reached no page. A press at which no browser window has the focus must not extend an earlier loan
- [ ] **A Person can go to the Space while the Agent clicks steadily.** The old window took the focus back in 4 of 4 runs; before ticket 30 the Person stayed in the Space in 4 of 4
- [ ] The gain of ticket 30 is kept: its tests pass unchanged, and its measurement in the same browser is repeated on openbox and Wayland
- [x] Both cases have a test that failed before the fix, with a steadily clicking Agent, that does not depend on fixed pauses
- [x] The Technical specification and the README name the limit for windows that the extension cannot see: an incognito window or one of another profile lost the focus for good after one click (4 of 4, also before ticket 30)

## What changed

- **Each press explains one loss of the focus.** Once the focus is back, the next loss needs a new press. Before, a returned focus was guarded for another second, so with steady clicks for ever: that was the cause of both findings.
- A press at which no browser window has the focus ends the guard instead of extending it. So does a focus that is nowhere for two looks in a row (about 10 ms): the Person has left for another program.
- A press could take the focus for 100 ms, before 250 ms. Since then the time follows the machine: see "On a busy machine".
- `input-gate.ts` did not change here. A drag on X11 works as before.

## What was measured

Chromium 161 on Linux arm64.

- **When a press takes the focus:** 232 of 240 presses took it, once each, mostly 10 to 40 ms after the press and at most 92 ms. The other 8 were on Wayland while the Person typed. With all cores busy, 5 of 222 took longer than 100 ms.
- **`chrome.windows.onFocusChanged` cannot tell the two apart.** A move by the Person and one by a press give the same event. It also reports "no window" late, after the focus is back, and then stays silent when the Person really leaves. So the extension still asks which window has the focus.
- **A steady Agent (a click about every 100 ms) and a Person who moves at a random moment:**

| Case | Before | After |
| --- | --- | --- |
| To the Space, openbox: sent back | 24 of 24 | 3 of 24 |
| To the Space, Wayland: sent back | 24 of 24 | 4 of 24 |
| To another program, openbox: letters in the window they left | 24 of 24, 7 to 10 of 10 letters | 4 of 24, 8 to 10 of 10 letters |

- **The gain of ticket 30, same browser:** after 360 clicks on openbox and 360 on Wayland the focus always came back. In `person-focus` 10 to 13 letters were lost on openbox and 0 to 3 on Wayland, as before.
- **Incognito window:** 0 of 5 letters arrived after one click, 4 of 4 times on openbox and on Wayland.

## What is still open

- **Boxes 1 and 2:** a move that happens between a press and the return of the focus (about 30 ms) looks the same as the effect of the press. The Person is then sent back and has to move again. On X11, if they went to another program, their next keys go to the window that they left. A trace showed the request of the Person and that of the extension within 1 ms, or no sign of the move at all. Looking every 1 ms instead of every 5 ms did not help (6 of 24), so it was not kept.
- **Box 3:** the e2e tests of ticket 30 pass with the same assertions, but one unit test needed one more line. `a press that takes the focus gives it back` moved the focus to a Space 180 ms after the only press and expected it back. This ticket asks for the opposite, so the test now makes a press first. Its assertions are the same.

## Tests

- `person-focus`: one new test for each case. The Person moves between two clicks of a steady Agent, so the result does not depend on the moment. With the old code both failed 3 of 3 times on openbox; on Wayland each failed 2 of 3 times.
- `focus-guard`: three new tests, each failed with the old code.

On fa8e638, the last code commit: all 44 e2e files headless, and 16 input and window files each on openbox and on Wayland (mutter), passed at the first try. All 712 other unit tests and the 14 of `check-g0` passed.

Not run: the other e2e files on openbox and Wayland, macOS, Google Chrome, Brave, GNOME Shell, and hosted CI. Only openbox and mutter were measured, no other window manager.

## Decisions for the owner to review

- **The focus is still returned after each press, although 1 move in 7 is undone when the Agent clicks without a pause.** Alternative: never return it, which is the only way found that never sends a key to a window that the Person left. But then every Person who types in another window loses the focus at the first click. To undo: remove the call in `input-gate.ts`.
- **The time for a press to take the focus follows the last moves: 100 ms to 1 s.** On a busy machine this sends more people back who went to the Space on purpose (see the figures below). Alternative: always 100 ms from the answer; then the focus sometimes stays in the Space after a click. To undo: let `raiseMs` in `focus-client.ts` return `RAISE_MS`.

## Review

By the author only, on both axes, because Codex had no credits. No independent reviewer has read any of this change.

## After the independent review

- **A second press in the moment when no window has the focus lost it for good** (a double click, for example): one such look ended the loan, although `giveBack` waits for two. Fixed: the press looks a second time. Test: "a second press while the focus is between two windows does not lose it" in `tests/unit/focus-guard.test.ts`, which failed before.
- **A press that takes the focus later than 100 ms was not undone.** The review confirmed it at 120 ms with a simulated desktop. Changed: see below.
- [x] **`person-focus` passes on a busy machine** (see "On a busy machine", with one limit). On Wayland with a load of 14 to 22 on 4 cores, 3 of 7 runs failed (2 of 3 before the change above, 1 of 4 with it): "The Person should have the focus back after a click", and "The first letter should arrive", which is the setup of a test. Hosted CI has to pass without a retry

## On a busy machine

Traces of the extension, and of what Chrome and mutter say to each other, gave these causes.

- **Product: the press took the focus too late.** Chrome answered a press after 5 to 25 ms, but mutter moved the focus up to 165 ms after that answer, once 300 ms. So counting from the answer alone was not enough: 11 of 378 presses on Wayland still came later than 100 ms. The time now starts at the answer and is twice the slowest of the last 8 moves, at least 100 ms, at most 1 s, and 300 ms before anything is measured.
- **Product: too many requests.** The extension asked for the focus every 5 ms. Chrome sends such requests to mutter one after the other, so about 100 of them could hold up the next move (844 ms once). The waits between them now get longer.
- **Test: the Person was not where the test thought.** Chrome reported their window as focused although the other program had the focus (2 of 12 setups on Wayland). The tests now go on only when a letter has arrived in that window. An Agent may take as long to start as the browser (30 s, before 10 s); it once took more than 10 s, and it is not known why.
- **Limit: mutter can stand still.** Once it answered nobody for 11.7 s, so the extension's requests for the focus failed. The extension stops asking after 1 s, and the focus stays in the Space until the Person goes back. Why mutter stopped is not known. One more failure looked the same in a trace of the extension; for two others, on earlier versions of this change, there is no trace.

**The tests stay strict about that limit:** all three tests on a desktop fail when the focus does not come back after a click, so a halt of mutter can fail them. A softer start of the two tests with a steady Agent was tried and taken back: in 28 runs under load it was never needed.

In `input-gate.ts` only the call of `keepFocusThroughPress` changed: it now also tells whether Chrome still has to answer.

**The Person's random moves, sent back:**

| Case | Before this change | After |
| --- | --- | --- |
| To the Space, Wayland, load up to 8 | 7 of 60 | 9 of 60 |
| To the Space, Wayland, load 14 to 39 | 18 of 180 | 36 of 180 |
| To the Space, openbox, load up to 8 | 3 of 24 | 3 of 24 |
| To another program, openbox, load up to 8 | 4 of 24 | 1 of 24 |

On a quiet machine it is not worse than before. **On a busy one it is about twice as often**, the price of the longer time. The openbox figures before this change are those of the first measurement above.

**Runs of `person-focus` on the final code, load 15 to 22 on 4 cores:** 16 in a row on Wayland and 12 in a row on openbox without a failure, four rounds in each process. The start of the two tests with a steady Agent was softer in these runs, but never made a difference. With the same product code, but before the last change of the tests, it was 16 and 12 as well.

Also passed: `person-focus` headless, `iframes` on openbox and Wayland, all 715 other unit tests and the 14 of `check-g0`. `focus-guard` has two new unit tests for the time of a press. In the others only the calls got the new argument; no assertion changed.

Not run: the other e2e files since this change, macOS, Google Chrome, Brave, GNOME Shell, and hosted CI. Reviewed by the author only.
