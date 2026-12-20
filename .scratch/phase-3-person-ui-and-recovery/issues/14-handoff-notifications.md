# 14: Hand-off notifications

**What to build:** The Notify me switch in the Overview is off by default and requests the optional notifications permission when turned on; declining leaves it off. A hand-off shows one desktop notification with the reason only; repeated state pushes do not repeat it; clicking focuses that Space's window. Hand-off works the same with notifications off.

**Blocked by:** 11

**Status:** resolved

- [x] Switch default off; permission asked on enabling only
- [x] One notification per hand-off, reason only
- [x] Click focuses the Space window
- [x] Declined permission leaves the switch off
- [x] `handoff-notice` passes
