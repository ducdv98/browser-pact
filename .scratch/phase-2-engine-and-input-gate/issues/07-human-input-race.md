# 07: Human-input race rules

**What to build:** Person input racing an Agent click: the shield cancels human `mousedown` but not `pointerdown`, blocks human presses and releases between the Agent's press and release, and on permit revoke reports what the page saw (`INPUT_INTERRUPTED` "no click event reached the page" or "could not be confirmed", with dispatched count).

**Blocked by:** 04

**Status:** ready-for-agent

- [ ] `human-input-race` e2e passes
- [ ] Keyboard clicks with detail 0 and label-forwarded clicks are left alone
- [ ] Messages say the page got the press and release and tell the Agent to check before retrying
