# 07: G1 unit tests for `broker` and `broker-client`

**What to build:** The G1 unit test files `broker` and `broker-client`, written from the Technical specification's wire protocol sections before any Phase 1 code. `broker` runs the real broker process against a fake extension over stdio and a real unix socket in a temporary state folder. `broker-client` checks the MCP server side of the link. Both fail only because the features are missing.

Parent spec: `.scratch/phase-0-foundations/spec.md` (section "G1 tests").

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] `broker` covers: token compared in constant time (`UNAUTHORIZED` "Invalid or missing token."), unsupported protocol (`BAD_REQUEST`), agentKey format and duplicates, the 5 s unauthenticated drop, the 1 MB line limit and 4 MB buffer drop, agentKey stamping, the reconnect proof, events routed to one agent or all, socket 0600 and folder 0700, token file 0600, one broker per machine user, stale socket removal
- [ ] `broker` uses a fake extension speaking 32-bit length-prefixed JSON over the broker's stdin/stdout
- [ ] `broker-client` covers: lazy connect on first request, `hello` contents (agentKey 12 random bytes base64url, agentName from `BROWSER_PACT_AGENT_NAME` or `claude-code-<pid>`, reconnect secret 43 chars), request ids, events, reconnect on the next request after a drop
- [ ] Everything runs in a temporary `BROWSER_PACT_HOME`
- [ ] Running them now fails only with module-not-found or the placeholder broker doing nothing; no harness or setup error
