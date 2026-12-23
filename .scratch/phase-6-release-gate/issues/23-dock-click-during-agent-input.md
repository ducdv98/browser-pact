# 23: One click on the Dock works while the Agent types

**What to build:** A Person who clicks Take over, Pause or Stop in the Dock while the Agent is in the middle of an action gets it on the first click. The Technical specification says that the Shield "exempts the dock, so Take over is always clickable".

**Blocked by:** 03 (Phase 2 follow-ups: permits, deadlines, routing and races)

**Status:** ready-for-agent

**What is known:** Chrome's native gate is closed between the steps of an action, so Chrome drops the Person's mouse input before the page sees it. Measured on 3cabe02 while `browser_type` typed 208 characters with `slowly`: it took 5 to 70 clicks (0.7 to 4.9 s) until Take over worked. In hosted run 51071981253 no click got through in about 10 s, and the test in `take-over` failed once. The shortcut is not affected.

- [ ] While an action runs, the first ordinary click of a Person (move to the button, press, release within a normal time) on each Dock button works, on a slow machine too
- [ ] The same holds for the grip and the tucked tab, or the ticket says why not
- [ ] A Person whose pointer rests on or moves over the Dock cannot stall the Agent without end
- [ ] The Person's input still does not reach the page: the input-isolation test passes unchanged, and none of the Agent's keys is lost
- [ ] The Agent cannot press the Dock, and a page cannot cause a hold
- [ ] The test in `take-over` needs one click, not many, and does not fail in 30 runs in a row
- [ ] The Technical specification describes the behaviour
