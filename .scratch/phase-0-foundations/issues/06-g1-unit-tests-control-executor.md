# 06: G1 unit tests for `control` and `executor`

**What to build:** The G1 unit test files `control` and `executor`, written from the Technical specification before any Phase 1 code. `control` is table-driven and covers every rule of the transition table, including `HUMAN_ASSIGN` and `AGENT_RECONNECTED`. `executor` covers the per-Space FIFO: order, pause wait and timeout, cancel, exclusive, deadlines and the bypass list. Both import the planned shared modules by their planned names and fail only because those modules are missing.

Parent spec: `.scratch/phase-0-foundations/spec.md` (section "G1 tests").

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] The `control` test has one case per rule of the Technical specification's transition table, including `HUMAN_ASSIGN` and `AGENT_RECONNECTED`, and checks the resulting control snapshot
- [ ] The `executor` test covers order, pause wait (120 s → `AGENT_PAUSED_TIMEOUT`), the 45 s deadline (raisable to 300 s), cancel and rejection of queued commands, exclusive commands, and the bypass list
- [ ] Tests use fake timers or injected clocks, never real waits of these lengths
- [ ] Each test imports the planned module by its planned name; running them now fails only with module-not-found
- [ ] Every expected value and error code comes from the Technical specification; nothing is loosened or skipped
