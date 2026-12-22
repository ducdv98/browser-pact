# 20: MCP server log and the isolated profile folder

**What to build:** Two places where the build differs from the documents, found while the README was written. A maintainer can read in `logs/mcp-<pid>.log` which Agent called which tool, when, for how long and with what outcome; and an isolated profile is where the Technical specification says it is.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] The MCP server writes `logs/mcp-<pid>.log` as the PRD and the Technical specification describe it, with a test that failed first
- [ ] The log holds no tool arguments, page data, tokens or typed text, and is readable only by the user
- [ ] A log that cannot be written never fails a tool call
- [ ] Old logs do not pile up without limit
- [ ] Code, tests and Technical specification agree on the folder of isolated profiles; profiles already made in the other folder are not lost without a word
