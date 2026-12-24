# 34: The Agent can use a frame that the page wrote itself

**What to build:** An Agent's click, typing and hover work in a same-origin iframe that the page filled with `document.open()` and `document.write()`, as some editors do.

**Blocked by:** 23 (One click on the Dock works while the Agent types; it changes the same code)

**Status:** ready-for-agent

**What is known:** Found by the second review of ticket 23; the defect is older than Phase 6's changes to the gate. A click in such a frame gave `TIMEOUT: The frame under the pointer did not answer` before and after ticket 23, one try each. Probable cause, not checked: `document.open()` takes the `message` listener of the overlay (`overlay-gate.ts`) away with those of the page, and `listen()` puts back only the input listeners.

- [ ] An Agent clicks, types and hovers in such a frame, also when the page writes it again later
- [ ] The same holds when the page writes its own top document again. Found by ticket 35: a click then fails with `INPUT_BLOCKED`, before and after that ticket
- [ ] The Person's input still does not reach that frame during an action: the test of ticket 23 for it passes unchanged
- [ ] The page cannot send or read the messages between the overlays by writing a frame
- [ ] The fix starts with a failing test
