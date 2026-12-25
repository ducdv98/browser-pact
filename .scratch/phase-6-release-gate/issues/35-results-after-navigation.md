# 35: No click lands on a page the Agent has not seen, and its own navigation is not told as the page's

**What to build:** An input goes only to the document that its target was found in, also with calls sent at the same time, and a result blames the page only for what the page did.

**Blocked by:** 32 (merged)

**Status:** resolved

**What is known:** Found by the independent check of ticket 32, in headless Chromium, compared with the code before it. Everything that ticket 32 set out to fix held.

- [x] **A click does not land on the wrong page when calls run at the same time.** Two clicks sent at once, the first one navigates: the second waits in the extension's queue after `readyFor` has checked, and hit the button at the same place of the new page in 13 of 26 (15 of 26 before ticket 32). The Technical specification promises a refusal with `PAGE_NAVIGATED`. The same holds for keys and drags. A direction: send the document of the target with `input.batch`, and let the extension refuse another one. Proven by `navigate-input`, "an input goes only to the document that its target was found in" and "a call that waits behind one that navigates does nothing on the new page" (clicks, keys, typing, a drag, a scroll, a frame)
- [x] **The Agent's own navigation is not told as something "the page did".** `browser_evaluate` with `history.pushState` or `location.href` within about 100 ms of a receipt: 6 of 6, new with ticket 32. The same for `browser_run` and `browser_cdp`. Proven by `results`, "a navigation that a tool of the Agent may have made is not told as something the page did"
- [x] **A click on a link that opens another program (`mailto:`) leaves nothing behind.** `navigating` is never cleared after it, so what the Agent does seconds later is still told as the page's (2 of 2). Proven by `results`, "a click on a link that opens another program is told as sent and leaves nothing behind"
- [x] **A click on such a link says that the input was sent.** It ended in `CDP_ERROR: Detached while handling command` or `INPUT_INTERRUPTED` in 7 of 10 (3 of 10 before; the cause is not known). Proven by the same test, 10 clicks
- [x] **A child frame that goes away does not make a tool on the main page fail.** With a frame that reloads every 120 ms, 5 of 50 calls failed with `PAGE_NAVIGATED`, "part of it may have been done", although nothing had been sent (6 of 50 with `CDP_ERROR` before). Proven by `results`, "a frame that goes away does not make a tool on the page around it fail" (a frame of the same site and one of another)
- [x] **The tests of tickets 25 and 32 do not depend on the speed of the machine.** By reading: in `results`, "an action on a page that stops answering" (block after 90 ms against a wait of 100 ms), "a receipt waits for a page that reacts" (modal after 60 ms, later ones after 400 ms), "a navigation that starts after the receipt" and "a tab of the Agent" (receipt within 400 ms); in `screenshot-settle`, the picture under 450 ms, and parts that pass on a slow machine without the fix. Proven by three runs of `results` (15 of 15 each) and `screenshot-settle` (3 of 3 each) with eight busy threads on four cores, load 18 to 22
- [x] Each fix starts with a failing test; see below

## What was built

- `input.batch` takes `documents`: the page's document when the call came, and that of each target. The extension asks Chrome (`Page.getFrameTree`) whether they are still there, together with the request for the permit and before the input is sent, and refuses with `PAGE_NAVIGATED` if not.
- A navigation during `browser_evaluate`, `browser_cdp` or `browser_debug`, or in the 100 ms after one, is told in a sentence of its own that says that the tool or the page made it.
- The cause of the mail link: Chrome ends the debugger's session when a page opens another program, so the answer to the release of the button never comes, although the page got it. The page is now asked whether it did.
- A frame that goes away during the search for a target is left out of the search.
- The older tests wait for conditions, or repeat a try in which the machine was too late to show anything. New unit tests of the page watcher try its limits with a clock that the test moves.

Before the fixes, the five new tests of the first five boxes failed for the reasons in the list above. For the part "leaves nothing behind", the test failed again with only the lines that end `navigating` taken out.

## Tests and figures

On `0e93ec8`, in headless Chromium on Linux: all 44 end-to-end files and all unit tests passed. An earlier run of `results` under load failed once in "network results, events and raw browser commands mask credentials in every body encoding", an older test that read the requests before the MCP server had heard of them; it now waits for the last event.

What the check costs a click was measured only on a busy machine:

- The same click sent with and without `documents` in turn, 300 of each, twice, at a load of 15 to 19: the fastest tenth took 35.0 against 36.1 ms and 48.8 against 49.9 ms, the median 82 against 72 ms and 83 against 77 ms. So under load the check costs about 6 to 11 ms at the median.
- `bench/run.ts` before and after, six pairs: the median click was faster after in four and slower in two, from 114 to 292 ms, so load decided it. A quiet benchmark is still to be made.

The review of the changes was the author's own. Nobody else has read them.

## Decisions for the owner to review

- **Coordinates, keys and text without a target are bound to the page that was there when the call came.** Alternative: let them go to whatever page is there, which is what the first box complains of. Undo: leave `page` out of `documents` in `mcp/phase-two-tools.ts`.
- **Raw input through `browser_cdp` is not bound.** A press and its release are separate calls there, and a refused release would leave the button down. So raw input can still reach a page that came in between. Undo: pass `documents` for it too.
- **A navigation that a tool can have made is told, without saying who did it.** Alternative: silence, which would hide a navigation of the page that came at the same time. A modal or a tab that such a tool opened can still be told as the page's.
- **The picture test compares with the same page without animations** (at most 300 ms more) where it had a fixed limit of 450 ms, because a slow machine misses a fixed limit without a defect. On a fast machine this allows somewhat more than before.
- **In the test that lets a page navigate 10 to 150 ms after a click, the new sentence counts as told too**, because the tool that is at work there is `browser_evaluate`.

## Found on the way, not fixed here

Both are the same in the code before this ticket (`369bff7`), one run each:

- After the page goes back to a document that Chrome kept (`history.back()`), every click fails with `PAGE_NAVIGATED: The frame has no overlay`, for as long as was tried (five tries over about 8 s, and 15 over about 24 s with the code of this ticket), until the page is loaded again. The overlay does not connect again. Whether the shield against the Person's input also fails there was not checked.
- After the page writes its own top document (`document.open()`), a click fails with `INPUT_BLOCKED`. Ticket 34 has the same for frames.

## Left for the owner

- The benchmark on a quiet machine, before and after: **done on 2026-12-25.** `bench/run.ts` on this arm64 machine, five runs of each version in turn with no other test running. Median of the medians, in ms:

  | | Before 35 (ce427ba) | After 35 (b0bf935) | 3b52957, all tickets but 40 |
  | --- | --- | --- | --- |
  | Click | 68.8 | 68.8 | 69.1 |
  | Navigating click | 121.6 | 121.9 | 126.1 |
  | Type | 77.6 | 77.6 | 81.5 |
  | Snapshot | 20.0 | 21.1 | 20.4 |
  | Wait | 70.2 | 70.3 | 70.2 |
  | Screenshot | 83.3 | 83.4 | 83.4 |
  | Overhead | 1.2 | 1.3 | 1.2 |
  | Task | 2703 | 2716 | 2786 |

  Ticket 35 costs nothing that can be measured. All later tickets together cost about 4 ms for typing (5%) and 3% for the whole task.
