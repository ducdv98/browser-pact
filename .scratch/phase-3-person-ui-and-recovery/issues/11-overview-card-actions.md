# 11: Overview card actions and New Space

**What to build:** Cards open their Space on click or Enter and offer take over, pause, resume, hand back, rename, details (raw agent name and key), open side panel (placeholder until Phase 4), "Stop agent, keep window" and "Stop and close Space" with the confirmation "Stop the task and close this Space?". The New Space card and `N` create a focused Space starting `USER_CONTROL(unclaimed)`. Every action is a trusted click that goes through the existing control state machine.

**Blocked by:** 09, 10

**Status:** ready-for-agent

- [ ] Each state's primary action works through the state machine
- [ ] Close asks for confirmation; cancelling changes nothing
- [ ] Rename and details work
- [ ] New Space creates a focused unclaimed Space
- [ ] Untrusted clicks do nothing
- [ ] Matching `overview` cases pass
