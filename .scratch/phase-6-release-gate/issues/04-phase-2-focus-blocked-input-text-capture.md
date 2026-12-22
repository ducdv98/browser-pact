# 04: Phase 2 follow-ups: focus, blocked input, `waitForText` and capture

**What to build:** An Agent's text goes into the intended field, a blocked click is judged correctly, `waitForText` reports only text its action caused, and full-page screenshots have the specified size. Check the remaining items under "Follow-up items" in the Phase 2 spec, give each a verdict, and fix those still open.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Each item has one verdict in the Phase 2 spec, as in ticket 03
- [ ] Focus is checked again after a field is cleared and before text goes in; if it moved, the Agent gets an interruption
- [ ] Scrollbars and borders are left out of blocked-input judgement
- [ ] `waitForText` ignores text that was on the page before the action
- [ ] Code, test and Technical specification agree on the full-page screenshot size; the owner approves any change to the specification
- [ ] Device emulation is lifted and applied again across Take over and Give back during a capture
- [ ] Each fix starts with a failing test at the highest existing seam

**Note:** Changes the same input code as ticket 03. Do the two one after the other.
