# 08: WebGL field and agent cursor with label

**What to build:** Add the WebGL renderer behind the same interface with fallback to 2D when WebGL is unavailable, and the agent cursor with critically damped spring (ω = 16 rad/s), 2.5 px idle bob and an action label that fades after 2.6 s, following the relayed coordinates.

**Blocked by:** 07

**Status:** ready-for-agent

- [ ] WebGL used when available and 2D otherwise, same behaviour
- [ ] Cursor follows relayed coordinates; label shows the action and fades
- [ ] Ambient frames capped near 30 fps; pointer activity uses display refresh
- [ ] `agent-field` passes in full
