# 13: Toolbar badge and hotkeys

**What to build:** The badge shows `!` amber when any Space needs the Person, else `REC` red while recording, else the number of Spaces with an Agent driving, else nothing; recomputed on every change (the recording flag is set in Phase 4). `Alt+Shift+E` takes over or gives back the focused Space and does nothing outside a Space. Chrome's debugging-bar Cancel still counts as Take over.

**Blocked by:** 10

**Status:** ready-for-agent

- [ ] Badge function unit covers all four outcomes and priorities
- [ ] Hotkey toggles control only in a Space window
- [ ] Cancel on the debugging bar maps to Take over
- [ ] Matching e2e cases pass
