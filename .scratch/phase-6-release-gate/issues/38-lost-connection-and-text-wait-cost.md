# 38: A lost connection does not hide what was sent, and waiting for a text does not slow a page down

**What to build:** When nobody knows how much input went out, the Agent is told so. `waitForText` costs a large page little, during the action and after the answer.

**Blocked by:** 04, 37 (it corrects both)

**Status:** ready-for-agent

**Where it comes from:** the second independent review, on a06397f. Its first finding (the side panel could not copy a report, because the id that cancels a request had the name of another argument) is fixed already; `panel` failed before.

- [ ] After a lost connection the Agent does not read "No click, key or text was sent to the page" unless that is known. Seen 3 of 3: `browser_press` with `repeat: 50`, the Broker ends in the middle, and the field had 5 to 7 characters. An error without `data.dispatched` becomes a count of 0 (`mcp/engine.ts` `inputBatch`, `mcp/tool-call.ts` `told`). The same holds for every other end from outside without a count
- [ ] `waitForText` with a text that is on the page already does not count the whole page at each change (`mcp/page-watch.ts`). Seen: typing 43 characters into a page that changes every 100 ms took 12 s with 15,000 elements instead of 3.4 s, and was cut short with `INPUT_INTERRUPTED` with 30,000
- [ ] Nothing of that wait goes on after the call has ended, also not after an error. Seen: from 15,000 elements the page stayed blocked for about 2 s of every 2 s until the next action
- [ ] The tests of ticket 04 for `waitForText` pass unchanged
- [ ] If the look before the action failed, text that was there before does not count as new, or the limit is in the specification
- [ ] A unit test shows that the arguments of a request reach the wire unchanged
- [ ] Each fix starts with a failing test at the highest existing seam
