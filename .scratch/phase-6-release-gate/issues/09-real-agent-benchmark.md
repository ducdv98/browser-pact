# 09: Real-Agent benchmark

**What to build:** A maintainer starts a real Claude Agent that does the quiz through the MCP server, and the quiz site decides whether it reached all 10 checkpoints.

**Blocked by:** 07 (Quiz site and scripted benchmark)

**Status:** ready-for-agent

- [ ] Claude Code runs without interaction, with only the browser-pact MCP server and a fixed prompt
- [ ] The verdict comes from the quiz site's record, never from what the Agent says
- [ ] The run stops at a hard limit on time and on cost
- [ ] The exact model ID, wall time, turns and cost are recorded as evidence
- [ ] Wall time is judged against the 41 to 56 s target with the 20% rule
- [ ] It starts only by hand or manual dispatch, never on a pull request or nightly
- [ ] The transcript of a failed run is kept locally and is not committed

**Note:** Needs a model credential from the owner, and each run costs money. Use the current Sonnet model.
