# 08: INPUT_BLOCKED detection

**What to build:** Detect Chrome dropping input (tab-modal dialogs) by the specified trigger, ask the destination then every document of the tab, release any pressed button, return `INPUT_BLOCKED` without naming the key, and let the MCP side turn "check before retrying" into "retry" when no earlier batch went out. Respect the not-judged cases and late-injected overlays.

**Blocked by:** 04

**Status:** ready-for-agent

- [ ] `input-blocked` e2e passes, including in a frame
- [ ] Not-judged cases never produce `INPUT_BLOCKED`
- [ ] Wording differs correctly when earlier input did or did not go out
