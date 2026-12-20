# 09: G1 e2e tests and their test-site pages

**What to build:** The G1 e2e files `isolation`, `cdp-scope`, `close-space`, `foreign-extension` and `local-files`, written from the Technical specification, each going through the harness, together with the test-site pages they use. Against the placeholders they run cleanly through setup and fail only because the Phase 1 features are missing.

Parent spec: `.scratch/phase-0-foundations/spec.md` (sections "G1 tests", "Test site").

**Blocked by:** 04

**Status:** ready-for-agent

- [ ] `isolation`: two Agents, each in its own Space, cannot see or act in the other's Space or tabs
- [ ] `cdp-scope`: deny-list and site scope enforced with real Chrome
- [ ] `close-space`: closing a Space closes Agent tabs, releases instead when the Person opened tabs, and the last Agent tab ending the Space gives `SPACE_CLOSED`
- [ ] `foreign-extension`: other extensions' in-page frames are removed from Space tabs
- [ ] `local-files`: `file:` URLs are refused everywhere and a tab showing a local file returns `LOCAL_FILE`
- [ ] Only the test-site pages these tests need are added
- [ ] Every file uses the harness; none starts Chrome, the broker or the MCP server itself
- [ ] Against the placeholders, every failure is the not-implemented marker or an assertion, never a harness error
