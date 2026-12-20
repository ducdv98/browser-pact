# 06: Dock persistence and tuck

**What to build:** The Person drags the Dock by its grip; the position persists across reload, navigation and restart through a validated background message (no direct storage access from the page), is clamped to the viewport, and tucks into a small tab against the left or right edge. Clicking the tab restores it. Never tucked while a hand-off waits. Buttons stay trusted-click only.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] Position persists and is clamped when the viewport shrinks
- [ ] Edge drag tucks; click on the tab untucks
- [ ] No tuck during a hand-off
- [ ] A page cannot read or write the preference
- [ ] Dock clamping and tuck unit tests and `dock-persistence` pass
