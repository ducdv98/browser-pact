# 16: Intercept and emulate

**What to build:** `browser_intercept` rules (mock or block, also in cross-site iframes) and `browser_emulate` (presets, size, scale, mobile, UA, touch, colour scheme, offline, reset), both lifted while the Person has control and re-applied after give back and after a new debugger session.

**Blocked by:** 13, 14

**Status:** ready-for-agent

- [ ] `emulation` and `emulation-hidpi` e2e pass
- [ ] Emulation and interception are off during take over and back after give back
- [ ] Preset values match the Technical specification
