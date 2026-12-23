# 27: Input gate: findings of the review after ticket 03

**What to build:** The races that the review of the merged input gate found are settled: each one is shown in Chrome and fixed, or shown not to happen, with the reason.

**Blocked by:** 23 (One click on the Dock works while the Agent types)

**Status:** ready-for-agent

**What is known:** A review by reading only, on commit 9a6b286. Nothing was reproduced yet, so prove each one before changing code. Line numbers are of that commit.

- [ ] **Same key at the same moment** (`input-gate.ts:258`, `overlay-gate.ts:172`): the permit is there and the native gate open before the Agent's key is sent. The Person's keydown of the same key would be admitted, and the Agent's refused as a second one, while the action reports success
- [ ] **The Dock moves under a routed press** (`overlay.ts:94` and `:257`, `input-gate.ts:422`): a press meant for an iframe lands on Take over after a resize. The top document has no permit for it, so the Dock does not know it as the Agent's
- [ ] **A step after the deadline** (`input-gate.ts:269`, `debugger-sessions.ts:626`): the deadline is checked before the debugger is attached, not after. A navigation in the same wait is missed too
- [ ] **A closed tab or Stop hides the count** (`tab-ops.ts:103` and `:186`): after a press, the raw `TAB_CLOSED` or Stop error reaches the Agent without saying that input went out
- [ ] **Tests that can pass without their fix:** the silent press document in `human-input-race:146` and `iframes:218`; the Dock click in `dock-persistence:133`, which passes if nothing is sent; the held button in `take-over:316`, whose hook swallows the press
- [ ] **A test with 0.4 s to spare:** the late step in `input-deadline:122` uses 1.6 s of a wait of 2 s
- [ ] **A Person's mouse move cuts an Agent's pointer drag, and the Agent is told that it worked.** Reproduced in the review of ticket 23, on the code before it too: with one short move of the Person, 34 of 60 drags on an element with `setPointerCapture` and 53 of 60 on a slider were cut, and each was reported as done
- [ ] **The page can see the Person's mouse through `:hover` during a pointer action.** Reproduced: `:hover` was true in 158 of 237 samples during the action, and never between actions. Fix it, or name it as a limit in the Technical specification
- [ ] **A frame written with `document.open()`:** a Person's clicks reached the page there during a pointer action, 2 to 4 of 20 before ticket 23. That ticket has to close it; check here that nothing is left
- [ ] The input-isolation test passes unchanged

**Not part of it:**

- Chrome refusing to detach while a foreign extension frame remains. Ticket 01 checked it with a real frame: Chrome ends the session itself, and the Person's clicks land.
- `TIMEOUT` with "safe to retry" after an earlier batch of the same tool call. It is in ticket 04. The case where a long earlier command uses up the reply time is recorded in ticket 03.
