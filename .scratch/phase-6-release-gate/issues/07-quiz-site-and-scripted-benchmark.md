# 07: Quiz site and scripted benchmark

**What to build:** A maintainer runs one command that takes an Agent through a local 10-round quiz by script, measures every latency target in the Technical specification, and writes the results as evidence.

**Blocked by:** 05 (`check:g6` and the evidence format)

**Status:** resolved

- [x] The quiz site is a local server with no dependencies; it records on the server which of the 10 checkpoints were reached (`bench/quiz-site.ts`, `tests/unit/benchmark.test.ts`)
- [x] The run uses the real MCP server, Broker and browser through the existing e2e harness (`bench/run.ts` through `withHarness`, `tests/e2e/benchmark.test.ts`)
- [x] Measured: overhead per call, click, navigating click, wait, snapshot, type, screenshot, and the median of the 10-round task (`tests/e2e/benchmark.test.ts` requires all eight measures; three full local runs)
- [x] Warm-up samples are left out; median, spread and sample count are reported (`bench/statistics.ts`, `tests/unit/benchmark.test.ts`)
- [x] Results carry the commit, browser and Node versions, operating system and machine type (`recordEvidence`, `tests/e2e/benchmark.test.ts`)
- [x] Unit tests cover the statistics and the checkpoint record, including repeated and out-of-order answers (`tests/unit/benchmark.test.ts`)
- [x] A short run in the test suite proves the command completes and writes valid evidence, without judging speed (`tests/e2e/benchmark.test.ts`)

## Use

- `npm run benchmark` builds, measures and writes `evidence/benchmark-scripted.json`. It exits 1 when a measure is over its limit, or when a call fails; a failed call writes no evidence. `-- --out DIR` writes elsewhere. `-- --short --out DIR` takes few samples.
- For ticket 09: `startQuizSite()` gives `newRun()`, with the address for the Agent (`url`) and the server's record (`record.reached`, `record.finished`). The first answer to a round is final, so an Agent cannot reach a checkpoint by trying every choice.

## Decisions for the owner to review

- **A round is: choose an answer, wait for "Answer noted.", press Next (which loads a page).** The documents do not define a round. One click, one wait and one navigating click add up to 143 to 155 ms by the targets, so ten rounds fit the 1.45 s target. Alternative: typed answers, which do not fit it. Undo: `roundPage()` and the loop in `bench/run.ts`.
- **Overhead is the time of `spaces_list`, seen by the MCP client.** The extension answers it from memory. The spec says that calls are timed from the client side; the Technical specification describes the overhead as MCP server to extension and back. Here an MCP ping alone took 0.14 to 0.35 ms, and the Broker and extension without the MCP server 0.54 to 0.61 ms, so the choice matters against a limit of 0.6 ms. Alternative: time inside the MCP server. Undo: the `overheadMs` line in `bench/run.ts`.
- **The wait is for text that appears 40 ms after the page is asked for it.** `browser_wait` looks every 50 ms, so it looks twice, which is the only reading that gives 69 to 73 ms. Alternative: another delay (`revealMs`).
- **Spread is the interquartile range**, so one stall does not hide the usual noise. 50 samples follow 10 warm-up calls; 10 tasks follow 2 warm-up tasks. Undo: `summarize()` and `size`.
- **A short run may not write into `evidence/`**, because its few samples could otherwise pass the gate.

## Comments

### 2026-12-23: local figures, not gate evidence

Shared arm64 machine, headless Chromium 161, load average 2 to 14. Three full runs, medians in ms (the wait sample was changed before run 3):

| Measure | Target | Run 1 | Run 2 | Run 3 |
| --- | --- | --- | --- | --- |
| Overhead | 0.5 | 1.21 | 1.61 | 1.18 |
| Click | 25 | 608 | 595 | 576 |
| Navigating click | 57 | 806 | 809 | 790 |
| Wait | 73 | 80 | 129 | 83 |
| Snapshot | 12 | 71 | 153 | 52 |
| Type | 21 | 1007 | 1024 | 1009 |
| Screenshot | 75 | 233 | 276 | 233 |
| Task | 1450 | 15407 | 15012 | 14626 |

These misses are too large to be noise. Expect click, navigating click, type, screenshot and task to miss on the hosted runner too. There are two causes in the product. Neither is changed here.

1. **The agent field without WebGL (defect).** Chrome had no WebGL here (`getContext('webgl')` is null), so `createCanvasRenderer` in `extension/src/agent-field-renderer.ts` draws about 18,000 arcs into 12 new `Path2D` objects per frame, 30 times per second or more, on the page's main thread.
   - *Time:* the same calls with `--force-prefers-reduced-motion`, which stops the drawing, took 225 instead of 559 ms (click), 247 instead of 787 (navigating click), 182 instead of 1040 (type) and 24 instead of 59 (snapshot). One pair of runs; a second pair was cut off.
   - *Memory:* a Space on a static test page, with no tool call at all, grew from 169 to 2690 MB in 36 s, about 70 MB per second, while the JavaScript heap stayed at 3 MB. Its renderer used 24 s of CPU. With reduced motion it stayed under 180 MB and used under 1 s. The same drawing in an ordinary page without a Space grew to 2668 MB, then fell to 395 MB: Chrome frees the paths late, which gives the sawtooth. So neither the quiz page, screenshots nor the runner causes it.
   - A Person whose Chrome has no WebGL has the same cost in every visible Space that an Agent drives.
2. **Fixed pauses.** `browser_click` always sleeps 60 ms and then 100 ms, `browser_type` 100 ms, and `browser_screenshot` waits for 120 ms without page changes (`mcp/phase-two-tools.ts`). A click cannot take less than 160 ms on any machine, against a limit of 30 ms. The 100 ms pause serves the rule that an HTML modal is reported if it opens within 100 ms after the action, so the Technical specification contradicts its own click target.

Ticket 08 needs a ticket for each of these that blocks ticket 18.

**Memory of the runner.** It holds only one number per sample, and its loops have fixed counts. Over three tasks its Node process stayed at 105 to 107 MB, the MCP server at 109 to 116 MB and the Broker at 85 to 86 MB. With the Broker stopped so that a call got no answer, all three stayed level until the call ended with `TIMEOUT` before 60 s, which ends a benchmark.

**One unexplained failure.** On 2026-12-23 one short run ended because a tool call got no answer in 60 s. The load average rose above 100 at that time. It did not come back in the later runs. The runner now names the tool and its time when a call fails.
