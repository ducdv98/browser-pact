# 37: A pause keeps the order of calls, and each answer says truly what was sent

**What to build:** After a pause, calls go on in the order in which the Agent made them. A call that has been answered sends nothing later. Each answer about input that was cut short gives one count, and it is right.

**Blocked by:** 27, 29 (it corrects how they work together)

**Status:** resolved

**Where it comes from:** the independent review of tickets 23, 27, 29, 35 and 36 on b7436c0. Its finding 2 (text of two calls at once in the wrong field) belongs to ticket 04.

- [x] A pause over 120 s ends every waiting call, and none of them sends anything at a later Resume. Seen: `browser_type` with `slowly` runs and a `browser_evaluate` waits behind it; the typing is answered with `INPUT_INTERRUPTED` at 140 s, and Resume then types the rest. Only the head of the queue has a pause timer, and the next one starts a new 120 s (`shared/executor.ts`, `mcp/broker-client.ts`, `mcp/engine.ts`). `executor`: "a pause ends all waiting commands 120 s after it began ..."; `pause`: "a pause longer than two minutes ends every waiting call ..."
- [x] When the MCP server gives up on a request, the extension does not carry it out later. `broker-client`: "each pause gives a request its whole time again, and one that is given up is cancelled"; `pause`: "a request that the MCP server gives up on ..."
- [x] The rest of an action goes on before the calls that waited behind it. Seen 5 of 5: an evaluate behind a slow typing read half the text after Resume (`mcp/engine.ts`). `pause`: "calls that waited behind a paused action come after the rest of it"
- [x] A closed tab or Space tells how much input went out, tested through the MCP tool. Seen 4 of 4: only `TAB_CLOSED` or `SPACE_CLOSED`. `take-over`: "a tool that a closed tab or Stop ends says once ..."; during a pause: `pause`, "a request that the MCP server gives up on, or whose tab closes ..."
- [x] The Agent reads one count, for the whole action. Seen 2 of 8: "8 of 76 input step(s) …" and "1 of 1 clicks, 9 of 43 keys" in one answer (`tab-ops.ts`, `mcp/tool-call.ts`). The same tests, and "what is left of the text goes only to the field it was meant for" in `pause`
- [x] A drag that was cut is called a drag, and a press without its release is not a finished click. Seen 4 of 4 (`mcp/tool-call.ts`, `shared/drag-paths.ts`). `take-over`: "a tool that a closed tab or Stop ends ..."; `input-deadline` (unit): "an ended call counts a click or a drag once it is finished ..."
- [x] A click that is aimed again after a pause counts once. `pause`: "a click that is aimed again after a pause counts once"
- [x] An action that ends on its deadline or an error releases a key that it holds. After Take over this can be impossible: then it is a limit in the specification. Seen 1 of 8: 10 keydowns, 9 keyups. `input-deadline`: "an action that ends in the middle of a key lets go of it ..."; the limit after Take over and Stop is in the specification
- [x] The tests of `pause` do not depend on the machine's speed: they wait until the text stops changing, not 150 ms, and have no 900 ms of fixed delays inside a 1,500 ms limit. They wait until the text has not changed for 1 s, hold Chrome's answer where the moment matters (`holdAnswer`), and have 4.5 s to spare in a limit of 5 s
- [x] Each fix starts with a failing test at the highest existing seam. The new tests of `pause`, `take-over`, `input-deadline` and `broker-client` failed on the code before. The test for a request that is given up was written after its fix and then run against the old code: the cancelled calls were not answered and it ran into its time limit. The new tests of `executor` need `CUT_SHORT`, so they cannot run on the old code

## What was built

- `shared/executor.ts`: a command that a pause cuts short gives back `CUT_SHORT` and keeps its place at the head of the queue. Each command has one pause timer, whether it waits or is at work.
- `tab-ops.ts`: the extension sends the rest of a burst itself after Resume, so the MCP server no longer does. One place puts `data.dispatched` on each error.
- `mcp/broker-client.ts`: each request has a `requestId`. If the client gives up on it, or its tool call has ended, `run.cancel` with that id ends what still waits. The time for a reply begins again after each pause.
- `mcp/tool-call.ts`: `told()` is the only place that puts the count into words, for each error of an input tool.
- `input-gate.ts`: an action that fails lets go of its keys, with a permit, so the page gets the `keyup`.

## Decisions for the owner to review

1. **The wire carries only data on the count.** Alternative: words in both places, which gave two counts in one answer. A client that talks to the Broker itself reads `data.dispatched`. The check in `take-over` now proves the data on the wire, and a new test the text of the tool. Undo: the messages in `shared/input-deadline.ts` and `input-gate.ts`.
2. **A click or drag that has only begun is told as `0 of 1 drags (1 begun, not finished)`.** Alternative: count the press.
3. **An action that is aimed again has no place in the queue.** Input that has not gone out is looked up again after Resume with new requests, so a call that waited behind it can come first, as it can between any two requests of a call without a pause. Alternative: a lock on the Space for a whole tool call, which would also hold back calls that today run side by side.
4. **`run.cancel` also takes a `requestId`.** Alternative: a new operation, which an older Broker would refuse.

## For the merge

- `mcp/page-watch.ts` is taken over from f6c28c1 of ticket 04, because `results` fails without it.
- The branch of ticket 04 conflicts in `input-gate.ts` and `engine.ts`. Keep this ticket's `inputBatch` without the loop, and add `typing` to its options and to its one request. In the gate keep both conditions: `progress.confirmed > confirmedBefore`, and `noteFocus` with `args.typing`.
