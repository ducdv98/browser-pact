# 14: Network, console and events

**What to build:** `browser_network` (list, get, clear, filters, bodies, masking), `browser_console` (messages, exceptions with stacks, log entries, sequence numbers) and `browser_events` for domains enabled via `browser_cdp`, with the specified per-tab limits.

**Blocked by:** 02

**Status:** ready-for-agent

- [ ] Each tool returns the specified shape on the test site
- [ ] Limits (400, 400, 1500) drop the oldest entries
- [ ] Credentials are masked in all three
