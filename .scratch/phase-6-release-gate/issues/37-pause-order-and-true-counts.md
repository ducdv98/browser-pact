# 37: A pause keeps the order of calls, and each answer says truly what was sent

**What to build:** After a pause, calls go on in the order in which the Agent made them. A call that has been answered sends nothing later. Each answer about input that was cut short gives one count, and it is right.

**Blocked by:** 27, 29 (it corrects how they work together)

**Status:** ready-for-agent

**Where it comes from:** the independent review of tickets 23, 27, 29, 35 and 36 on b7436c0. Its finding 2 (text of two calls at once in the wrong field) belongs to ticket 04.

- [ ] A pause over 120 s ends every waiting call, and none of them sends anything at a later Resume. Seen: `browser_type` with `slowly` runs and a `browser_evaluate` waits behind it; the typing is answered with `INPUT_INTERRUPTED` at 140 s, and Resume then types the rest. Only the head of the queue has a pause timer, and the next one starts a new 120 s (`shared/executor.ts`, `mcp/broker-client.ts`, `mcp/engine.ts`)
- [ ] When the MCP server gives up on a request, the extension does not carry it out later
- [ ] The rest of an action goes on before the calls that waited behind it. Seen 5 of 5: an evaluate behind a slow typing read half the text after Resume (`mcp/engine.ts`)
- [ ] A closed tab or Space tells how much input went out, tested through the MCP tool. Seen 4 of 4: only `TAB_CLOSED` or `SPACE_CLOSED`
- [ ] The Agent reads one count, for the whole action. Seen 2 of 8: "8 of 76 input step(s) …" and "1 of 1 clicks, 9 of 43 keys" in one answer (`tab-ops.ts`, `mcp/tool-call.ts`)
- [ ] A drag that was cut is called a drag, and a press without its release is not a finished click. Seen 4 of 4 (`mcp/tool-call.ts`, `shared/drag-paths.ts`)
- [ ] A click that is aimed again after a pause counts once
- [ ] An action that ends on its deadline or an error releases a key that it holds. After Take over this can be impossible: then it is a limit in the specification. Seen 1 of 8: 10 keydowns, 9 keyups
- [ ] The tests of `pause` do not depend on the machine's speed: they wait until the text stops changing, not 150 ms, and have no 900 ms of fixed delays inside a 1,500 ms limit
- [ ] Each fix starts with a failing test at the highest existing seam
