# 17: Trace, debug, browser_cdp Input routing and capabilities

**What to build:** `browser_trace` (JSON plus metrics summary, existing path refused while trace keeps running), `browser_debug` (breakpoints, stepping, state, evaluate), `browser_cdp` routing `Input.*` through the gate instead of `UNSUPPORTED`, `Input.setInterceptDrags` stays refused, and `browser_capabilities` reporting the gate.

**Blocked by:** 04

**Status:** ready-for-agent

- [ ] Trace and debug work on the test site
- [ ] Raw `Input.*` obeys shield, permits and deadlines
- [ ] `browser_capabilities` reports whether the gate is available
- [ ] Unit `cdp-scope` and `policy-keys-snapshot` still pass with reviewed snapshot changes
