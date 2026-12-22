# 03: Phase 2 follow-ups: permits, deadlines, routing and races

**What to build:** A Person's input is never left blocked, and an Agent is told the truth when its input was cut short. Check each item under "Permit and deadline lifecycle" and "Input routing and races" in the Phase 2 spec against the current code, give it a verdict, and fix those still open.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Each item has one verdict in the Phase 2 spec: fixed (with the test that proves it), open and now fixed, or not applicable (with the reason)
- [ ] A document that got a permit request is revoked and restored even if its acknowledgement timed out
- [ ] A timeout after part of the input went out is reported as `INPUT_INTERRUPTED`
- [ ] A missing revoke report during a button race counts as an unconfirmed click
- [ ] The cross-site drag rule is enforced where the extension dispatches input
- [ ] Each fix starts with a failing test at the highest existing seam
- [ ] The input-isolation test still passes: none of more than 10,000 Person clicks land and all 60 Agent keystrokes do

**Note:** Changes the same input code as ticket 04. Do the two one after the other.
