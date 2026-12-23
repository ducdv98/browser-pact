# 26: The Agent receives all of our instructions

**What to build:** The instructions of our MCP server fit into what Claude Code passes on, so that no rule is lost.

**Blocked by:** None

**Status:** ready-for-agent

**What is known:** Found by ticket 09. `agentInstructions` in `mcp/tool-schemas.ts` has 4,949 characters. Claude Code's documentation says that it cuts server instructions after 4,096. The end is lost: part of the rule for `INPUT_BLOCKED`, reports, recordings, `browser_cdp`, and closing the Space when finished. The Technical specification says that the instructions ship word for word, so both change together.

- [ ] The limit was checked against Claude Code's current documentation, and the ticket names the page; the same limit for tool descriptions was checked too
- [ ] The instructions are at most 4,096 characters, with some room, and a test fails when they or a tool description grow past the limit
- [ ] Every rule of the old text is still there, in the instructions or in the description of the tool it is about; the ticket lists where each one went
- [ ] The rules that protect the Person come first
- [ ] The Technical specification and the shipped text agree word for word, checked by a test
