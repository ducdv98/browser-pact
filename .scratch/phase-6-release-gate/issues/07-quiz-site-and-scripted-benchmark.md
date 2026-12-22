# 07: Quiz site and scripted benchmark

**What to build:** A maintainer runs one command that takes an Agent through a local 10-round quiz by script, measures every latency target in the Technical specification, and writes the results as evidence.

**Blocked by:** 05 (`check:g6` and the evidence format)

**Status:** ready-for-agent

- [ ] The quiz site is a local server with no dependencies; it records on the server which of the 10 checkpoints were reached
- [ ] The run uses the real MCP server, Broker and browser through the existing e2e harness
- [ ] Measured: overhead per call, click, navigating click, wait, snapshot, type, screenshot, and the median of the 10-round task
- [ ] Warm-up samples are left out; median, spread and sample count are reported
- [ ] Results carry the commit, browser and Node versions, operating system and machine type
- [ ] Unit tests cover the statistics and the checkpoint record, including repeated and out-of-order answers
- [ ] A short run in the test suite proves the command completes and writes valid evidence, without judging speed
