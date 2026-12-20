# 09: G1 e2e tests and their test-site pages

**What to build:** The G1 e2e files `isolation`, `cdp-scope`, `close-space`, `foreign-extension` and `local-files`, written from the Technical specification, each going through the harness, together with the test-site pages they use. Against the placeholders they run cleanly through setup and fail only because the Phase 1 features are missing.

Parent spec: `.scratch/phase-0-foundations/spec.md` (sections "G1 tests", "Test site").

**Blocked by:** 04

**Status:** done

- [x] `isolation`: two Agents, each in its own Space, cannot see or act in the other's Space or tabs
- [x] `cdp-scope`: deny-list and site scope enforced with real Chrome
- [x] `close-space`: closing a Space closes Agent tabs, releases instead when the Person opened tabs, and the last Agent tab ending the Space gives `SPACE_CLOSED`
- [x] `foreign-extension`: other extensions' in-page frames are removed from Space tabs
- [x] `local-files`: `file:` URLs are refused everywhere and a tab showing a local file returns `LOCAL_FILE`
- [x] Only the test-site pages these tests need are added
- [x] Every file uses the harness; none starts Chrome, the broker or the MCP server itself
- [ ] Against the placeholders, every failure is the not-implemented marker or an assertion, never a harness error

## Comments

- All eight cases across the five files ran with headless Chrome on Linux ARM64. Each reached an MCP tool call and failed with `INTERNAL: Not implemented in this build.` No harness errors or skips occurred. The remaining box awaits a run across the pull-request CI matrix.
- `npm run typecheck` passed. A separate harness check exercised Person tab opening, navigation from HTTP to a `file:` fixture, and tab closure in Chrome.
- Isolation checks access to the contents of the other Space in both directions. The specification defines `spaces_list` as a shared view of Space summaries.
- Close and local-file cases use Chrome's tab API from the harness to simulate the Person's tab-strip and address-bar actions across window managers.
