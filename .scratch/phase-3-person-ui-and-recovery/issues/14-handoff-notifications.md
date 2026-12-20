# 14: Hand-off notifications

**What to build:** The Notify me switch in the Overview is off by default and requests the optional notifications permission when turned on; declining leaves it off. A hand-off shows one desktop notification with the reason only; repeated state pushes do not repeat it; clicking focuses that Space's window. Hand-off works the same with notifications off.

**Blocked by:** 11

**Status:** ready-for-agent

- [ ] Switch default off; permission asked on enabling only
- [ ] One notification per hand-off, reason only
- [ ] Click focuses the Space window
- [ ] Declined permission leaves the switch off
- [ ] `handoff-notice` passes
