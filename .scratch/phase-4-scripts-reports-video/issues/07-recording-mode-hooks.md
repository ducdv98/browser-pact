# 07: Recording mode hooks

**What to build:** `record.state` with mode live or clean hides the Dock, dot field and edge light, shows a brief Dock with a REC mark on mouse movement, and sets the toolbar badge to `REC` (below `!`). The Shield keeps working, a hand-off shows the Dock as usual, and stop, cancel or Space close restores everything.

**Blocked by:** 01

**Status:** resolved

- [x] Effects hidden and restored on mode change
- [x] Badge shows `REC` only when nothing needs the Person
- [x] Shield still blocks input while recording
- [x] Hand-off Dock visible during recording
