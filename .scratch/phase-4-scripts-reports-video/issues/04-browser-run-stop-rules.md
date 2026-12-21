# 04: browser_run stop rules

**What to build:** When the Person takes over or stops, the Space closes, or the extension is lost, the script dies at once and uncatchably, even while sleeping, with the "stopped at step N, line L" message. `run.cancel` makes the extension refuse leftover commands. A watchdog kills the child if the MCP server dies. A failed run adds a page snapshot (not while paused).

**Blocked by:** 03

**Status:** resolved

- [ ] Take over during a running and a sleeping script stops it and no later call acts
- [ ] Leftover queued commands are refused after the run ends
- [ ] Killing the server with SIGKILL leaves no child process
- [ ] Failed run includes a snapshot except while paused
