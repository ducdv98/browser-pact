# 40: The tests pass on hosted Brave

**What to build:** Every e2e file passes the first time in Brave on Linux and macOS. Each cause is found and fixed in the product, or in the test when the test is wrong.

**Blocked by:** None

**Status:** resolved

**Where it comes from:** hosted run 51669434325 on 250cbe0. "Twice" means that the retry failed too.

- [x] `agent-field`, two tests, Linux and macOS, twice: a cleared field shows dots, 244 pixels instead of 0. Brave changes what a page reads from a canvas; `screenshot-settle` had the same cause and reads on the extension page
- [x] `input-deadline`, "a page that answers only after the deadline gets its shield back" (Linux, twice): a success, then `INPUT_INTERRUPTED`, instead of `TIMEOUT`
- [x] `dock-click`, "a mouse on the Dock does not stop the Agent ..." (Linux, passed on retry): the text was undefined at line 381
- [x] `results`, "a click on a link that opens another program ..." (Linux): `INPUT_BLOCKED`, a dialog is probably open
- [x] `results`, "a frame that goes away ..." (Linux): `ELEMENT_AMBIGUOUS`, `#noop` matched two elements
- [x] `kept-page`, "the Agent works and the Person's input stays out ..." (macOS, twice): `PAGE_NAVIGATED` on a page that came back from the browser's memory
- [x] A product defect has a test that fails without its fix; no test is skipped or loosened
- [x] The files above pass five times in a row on their hosted platform

## Causes and what was done

- **`agent-field`: the test.** Brave flips the lowest bit of some red, green and blue values that a page reads from a canvas, never the opacity (`brave_session_cache.cc`, `PerturbPixels`). The test now asks whether any pixel has opacity.
- **`input-deadline`: the test.** The page was made busy by a timer that could start after the keys had arrived. The page now says that it is busy before the keys are sent.
- **`dock-click`: the test.** Chrome holds all tasks of a page back after each press until it has painted (`DeferRendererTasksAfterInput`). The test pressed about 40 times a second until the receipt came, so once the page did not answer the receipt's question for 3 s; a probe caught it with the note "the page has not answered since". At 8 clicks and 8 keys a second a task waited at most 20 ms. The input now stops when the text is in.
- **`results`, the link to another program: Brave asks the Person before each `mailto:` link, Chrome does not.** `INPUT_BLOCKED` with the advice to hand off is right. The test's profile now allows it, as it does for the other questions that only Brave asks.
- **Product defect behind that dialog:** some clicks gave `INPUT_INTERRUPTED` with the advice to check and retry. The shield changes under the resting pointer, and the events of that counted as a sign that input arrived. It happens in Chromium too, with a `tel:` link. Test: `input-blocked`, "while the browser asks whether a link may open another program, each click tells the Agent to hand off".
- **Product defect, `results`, the frame that goes away:** a frame that moved to another process during the search was searched there, but its result was used in the page's own session. Chrome numbers objects alike in each process (`0.1.1`), so it named the result of an earlier search. Tests: `results`, "a frame that moves to another process during the search gives no element of an earlier search", and `selector-errors` (also for an older extension).
- **`kept-page`: the test, and macOS rather than Brave.** Chrome tells of a page that came back only after the page itself has noticed (15 to 74 ms after the step on macOS). A call before that was refused as meant for the page before, with nothing sent; the next call worked each time. The test now waits until the Agent has been told.
- **`results`, the first test, found in a later run on macOS Brave: the test.** The first click on a machine that had just started took more than the 5 s allowed for a receipt (the whole test 18.8 s, then 5 to 7 s in the next four rounds). The limit shows that the wait for a text does not last to its end, 10 s. Both are now three times as long. With the defect that it guards against put back (a deadline that is not a whole number), the test still fails.

## Evidence

Hosted, each file without a retry, 2026-12-25. `results` ran on the last code commit 5a4bedf; the other files on 6a156a8 or 36ac987, which differ from it only in the first test of `results` and in this ticket.

| File | Linux Brave | macOS Brave | macOS |
|---|---|---|---|
| `agent-field`, `input-blocked`, `input-deadline` | 5 of 5 (51692441453) | 5 of 5 (51692441453) | 2 of 2 (51679237007) |
| `kept-page` | 5 of 5 (51692441453) | 5 of 5 (51692441453) | 5 of 5 (51706134532, on 5a4bedf) |
| `results` | 5 of 5 (51710163403) | 4 of 5 (51702739568) before the change to its first test, 5 of 5 after it (51710163403) | 2 of 2 (51679237007) |
| `dock-click` | 5 of 5 (51695830636, 51697463072, 51697677405) | 2 of 3: "one click works on each Dock button while the Agent types" passed its deadline, which ticket 41 has and fixes | not run |

Locally on 5a4bedf: 742 unit tests without `check-g0`, and `results` 19 of 19. On 6a156a8 the other five files. `iframes` also passes with the extension from before this ticket and the new server, and the other way round.

## Decisions for the owner to review

- **A call in the moment before Chrome tells of a kept page is still refused with `PAGE_NAVIGATED`.** Alternative: ask Chrome for the page's document at the start of each action, which costs each action a round trip. The refusal sends nothing and says what to do. Undo: refresh `topDocument` in `act` (`mcp/phase-two-tools.ts`).
- **The Brave test profile allows `mailto:` for the test site.** Alternative: expect the question in Brave; the new `tel:` test covers that in both browsers. Undo: take `protocol_handler` out of `tests/e2e/harness.ts`.

## After the first full hosted run (51713531061, 2026-12-25)

- **Product, a side effect of the fix for clicks behind a dialog:** a press of the Agent that lands on the Dock, because the Dock moved, was reported as `INPUT_BLOCKED` with a dialog as the reason. The Dock refuses such a press before the gate counts it. It now counts as arrived, so the answer is `INPUT_INTERRUPTED` again. `human-input-race` shows it; that file was not among the ones run for this ticket.
- **Test:** the browser's question about the phone link opens a moment after the click, so on openbox the next click could still arrive. The test now waits for the question, and checks that exactly the clicks reported as done reached the page. After that, all twelve clicks must be refused, as before.
