# 10: Manual script runner, Overlay visuals, Overview and Dock

**What to build:** A maintainer on macOS starts a script that sets up the scene, says what to look for, asks for a verdict on each point and records it as evidence. The first two scripts cover the Overlay visuals, and the Overview and Dock.

**Blocked by:** 05 (`check:g6` and the evidence format)

**Status:** ready-for-agent

- [ ] Scripts end in `.manual.ts`, use the existing e2e harness in headed mode, and never run in the automated suite
- [ ] Each point has its own expectation and verdict; a stopped script leaves no passing evidence
- [ ] Overlay visuals: edge light, cursor and label, dot field, light and dark pages, reduced motion
- [ ] Overview and Dock: keyboard only, both themes, drag and tuck
- [ ] Evidence carries the commit, date and platform, and `check:g6` reads it
