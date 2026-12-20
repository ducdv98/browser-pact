# 02: Tracer: engine core and browser_snapshot

**What to build:** An Agent can see a page. Per-tab engine state with the specified limits, lazy domain setup (`ensureTab`), rebuild on debugger attach, refs stable per session and backend node until navigation, and `browser_snapshot` in the specified format (viewport and full-page scope, `root`, `maxLines`, truncation notes, url/title lines, overlay nodes excluded, password fields and masked values never shown).

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] `browser_snapshot` returns the specified format through an MCP client
- [ ] Refs keep their numbers across snapshots and reset on navigation
- [ ] Viewport scope omits off-screen nodes and says so
- [ ] Unit `snapshot` passes from recorded accessibility trees
- [ ] Overlay nodes and password values never appear
