# 11: Overview card actions and New Space

**What to build:** Cards open their Space on click or Enter and offer take over, pause, resume, hand back, rename, details (raw agent name and key), open side panel (placeholder until Phase 4), "Stop agent, keep window" and "Stop and close Space" with the confirmation "Stop the task and close this Space?". The New Space card and `N` create a focused Space starting `USER_CONTROL(unclaimed)`. Every action is a trusted click that goes through the existing control state machine.

**Blocked by:** 09, 10

**Status:** resolved

- [x] Each state's primary action works through the state machine
- [x] Close asks for confirmation; cancelling changes nothing
- [x] Rename and details work
- [x] New Space creates a focused unclaimed Space
- [x] Untrusted clicks do nothing
- [x] Matching `overview` cases pass

The combined action e2e reaches the Saved Spaces assertion after verifying Enter, Rename, the trusted New Space click and the `N` key. Separate Chromium checks covered Details, Dismiss, the side panel, Stop, and both choices in the close dialog. The complete combined case requires ticket 12.
