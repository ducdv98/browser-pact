# 38: A lost connection does not hide what was sent, and waiting for a text does not slow a page down

**What to build:** When nobody knows how much input went out, the Agent is told so. `waitForText` costs a large page little, during the action and after the answer.

**Blocked by:** 04, 37 (it corrects both)

**Status:** resolved (the box on failing tests first stays open: the tests were written beside the fixes, and fail on the old code)

**Where it comes from:** the second independent review, on a06397f. Its first finding (the side panel could not copy a report, because the id that cancels a request had the name of another argument) is fixed already; `panel` failed before.

- [x] After a lost connection the Agent does not read "No click, key or text was sent to the page" unless that is known. Seen 3 of 3: `browser_press` with `repeat: 50`, the Broker ends in the middle, and the field had 5 to 7 characters. An error without `data.dispatched` becomes a count of 0 (`mcp/engine.ts` `inputBatch`, `mcp/tool-call.ts` `told`). The same holds for every other end from outside without a count. `take-over`: "a tool whose connection is lost in the middle ..."; `input-deadline` (unit): "after a lost connection the Agent hears ..."
- [x] `waitForText` with a text that is on the page already does not count the whole page at each change (`mcp/page-watch.ts`). Seen: typing 43 characters into a page that changes every 100 ms took 12 s with 15,000 elements instead of 3.4 s, and was cut short with `INPUT_INTERRUPTED` with 30,000. `page-watch`: "text that stays on the page costs no count ...", "counting a large page takes a twentieth ..."; measurements below
- [x] Nothing of that wait goes on after the call has ended, also not after an error. Seen: from 15,000 elements the page stayed blocked for about 2 s of every 2 s until the next action. `page-watch`: "nothing of the wait for a text goes on ..."; `results`: "waitForText notices old text that goes for a moment ...". Where nobody can reach the page any more (Take over, Stop, lost connection, open dialog), it ends by itself after 10 s; this is in the specification
- [x] The tests of ticket 04 for `waitForText` pass unchanged. `results`, unchanged
- [x] If the look before the action failed, text that was there before does not count as new, or the limit is in the specification. `page-watch`: "after a look that failed ..."
- [x] A unit test shows that the arguments of a request reach the wire unchanged. `broker-client`: "the arguments of a request reach the wire unchanged ..."
- [ ] Each fix starts with a failing test at the highest existing seam. The new tests were written together with the fixes, then run against the old product code: all failed there except the one for the wire, whose defect was fixed before. Several `page-watch` tests fail there because the old watcher has another interface. No end-to-end test covers a look that failed, or the cost on a large page: that would depend on the machine's speed, so the unit tests count the looks

## Measurements

Local machine, Chromium 1260, headless. The page has a line "Already saved" and changes another line every 100 ms. `browser_type` with `slowly` types 43 characters into it, with `waitTimeoutMs: 1000`. "Redrawn": the page also replaces the line that holds the text with the same line every 100 ms. "Blocked after": how much of the 2 s after the answer the page was blocked. One run each.

| Elements | One `countText` (ms), before / after | No `waitForText` (s) | Old text (s) | Text that is not there (s) | Redrawn (s) | Blocked after, old text (ms) |
| --- | --- | --- | --- | --- | --- | --- |
| 7,500 | 46 / 48 | 2.3 / 2.4 | 5.3 / 3.0 | 3.0 / 3.0 | 13.0, interrupted / 3.2 | 983 / 0 |
| 15,000 | 94 / 97 | 3.4 / 3.1 | 14.9, interrupted / 3.4 | 3.6 / 3.4 | 16.2, interrupted / 4.0 | 1,927 / 0 |
| 30,000 | 217 / 193 | 5.4 / 4.6 | 18.3, interrupted / 4.7 | 5.1 / 4.7 | 23.5, interrupted / 6.6 | 2,282 / 0 |
| 60,000 | 422 / 389 | 18.2, interrupted / 11.9 | 25.8, interrupted / 10.4 | 13.6, interrupted / 10.0 | 9.3, TIMEOUT / 14.1, interrupted | 2,354 / 1,364 |

With `waitForText` the times include the second of waiting. "Interrupted" is `INPUT_INTERRUPTED`. With 60,000 elements the page is blocked by its own changes too: 1,252 ms of the 2 s after an action without `waitForText`. There a page that redraws the old text all the time still cuts the typing short.

## Decisions for the owner to review

1. **The watcher keeps the text nodes that hold the old text** and counts the page again only when one of them is touched. Alternative: count at most every few hundred milliseconds, which costs a large page time although nothing happened to the text. Undo: `stillHeld` in `mcp/page-scripts.ts`, `followText` in `mcp/page-watch.ts`.
2. **The rest after a look depends on what the look took** (`TEXT_REST`), so small pages are looked at as often as before. On a large page text is found later: up to about 0.4 s with 15,000 elements, 1.6 s with 60,000. Alternative: a fixed interval.
3. **After a look that failed, the wait can end with `TIMEOUT` although the action brought the text.** Alternative: count old text as new, a wrong success.
4. **An input without a count is unknown**, also when the Broker refused it before it reached the extension. Alternative: a list of the refusals that sent nothing.

## Review

Codex is out of credits, so both reviews (Standards and Spec) are by the author. They found, and the final code fixes: waiting for the rest inside the page held up other calls of the Space, so the tool waits instead; the rest of one action delayed the first look of the next.
