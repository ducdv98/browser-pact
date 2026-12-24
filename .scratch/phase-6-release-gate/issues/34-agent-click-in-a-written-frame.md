# 34: The Agent can use a frame that the page wrote itself

**What to build:** An Agent's click, typing and hover work in a same-origin iframe that the page filled with `document.open()` and `document.write()`, as some editors do.

**Blocked by:** 23 (One click on the Dock works while the Agent types; it changes the same code)

**Status:** resolved (one box stays open as an accepted limit, for the owner to review)

**What is known:** Found by the second review of ticket 23; the defect is older than Phase 6's changes to the gate. A click in such a frame gave `TIMEOUT: The frame under the pointer did not answer` before and after ticket 23, one try each. Probable cause, not checked: `document.open()` takes the `message` listener of the overlay (`overlay-gate.ts`) away with those of the page, and `listen()` puts back only the input listeners.

- [x] An Agent clicks, types and hovers in such a frame, also when the page writes it again later. Proven by `written-page`, "the Agent clicks, types and hovers in a frame that the page writes, again and again"
- [x] The same holds when the page writes its own top document again. Proven by `written-page`, "the Agent works in a page that writes itself again…". The click itself worked already before this change, see below
- [x] The Person's input still does not reach that frame during an action: the test of ticket 23 for it passes unchanged (`acceptance`)
- [ ] The page cannot send or read the messages between the overlays by writing a frame. True for frames of the same origin, the only ones that a page around them can write. A frame of another origin that writes itself can read or stop its own message, but not use it; see the decision
- [x] The fix starts with a failing test: three of the four tests of `written-page` failed on c5b4c01, and the fourth fails there since it also presses Enter in the Dock

## Cause

Checked in Chromium: `document.open()` removes the listeners of the document, the window and every element in the document, also inside a closed shadow root. Only the input listeners were put back. So these were lost:

- the `message` listener: a click in a written frame gave `TIMEOUT`, in a frame of another site that writes itself too;
- the `pageshow` listener of ticket 36: a page that wrote itself and came back from the browser's memory had no overlay (`PAGE_NAVIGATED`);
- the listeners of the Dock: Enter on a button did nothing. A mouse click still worked, because the Dock also follows the mouse on the window. The grip was lost too (from the code, no test);
- the repair of the top layer (`toggle`, `fullscreenchange`, `focusin`) and the sizes and visibility of the effects (from the code, no test).

Observers, timers and the overlay's variables stay. The overlay element is removed and was put back already.

The `INPUT_BLOCKED` of a click in a written top document, found by ticket 35, does not occur on c5b4c01: its probe passed there 12 of 12 times. Ticket 35 tried it on code without ticket 23, which probably fixed it by putting the input listeners back; that was not tried separately.

## What was built

- `extension/src/kept-listeners.ts`: every listener of the overlay that `document.open()` can take goes through `listen`. An observer of the document's children puts them all back, in the first order, right after the script that wrote the document.
- `overlay-gate.ts`: a same-origin frame gets its nonce through a function of its own overlay in the isolated world, without a message. For a frame of another origin the claim holds its place in the frame tree. Without that place, the test in which a page passes the message on to another frame fails: the click is reported as done, although the frame did not get it.
- No change in `extension/src/background/`.

## Final runs

On 3476fce, after the merge of tickets 27 and 29: all 727 unit tests without `check-g0`; `written-page` 5 of 5; `acceptance`, `dock-click`, `take-over`, `iframes`, `kept-page`, `human-input-race` and `navigate-input` once each, all passed. Not run: `check-g0`, the other end-to-end files, hosted CI, macOS.

Before the merge `iframes` failed once: "clicks land where they are aimed..." read the address of a frame that had not loaded yet. The test now waits for the address of every frame; the file has passed all three runs since.

## Decisions for the owner to review

- **The Agent may act in a frame of another origin that writes itself**, although that frame can read its own nonce. The nonce is used once and is worth nothing elsewhere. If the frame stops the message, the Agent gets `TIMEOUT` ("did not answer") and nothing is sent. Alternative: refuse every such frame, which does not keep it from reading the message either. Undo: do not put the `message` listener back in `overlay-gate.ts`.

- **The open box is accepted as a limit.** A frame of another origin that writes itself can only read or stop the message meant for itself. It cannot use it for another frame, and the worst result is an Agent action that is refused. Decided by the lead, not by the owner.

## Left as it is

- A listener that the page puts on the window in the same script as `document.open()` comes before the Shield's, so it can see a Person's key in that document. Ticket 23 lists this too. The mouse is kept off by the blocker of the top document.
- Frames in a shadow tree have no place in Chrome's list. Two frames of other origins there, together with the page around them, could still pass a nonce on.
- If a frame is removed between the message and the claim, the places differ and the Agent gets `TIMEOUT`, which is safe to retry.
- The review on both axes was the author's own.
