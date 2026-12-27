# browser-pact — Roadmap

Dec 20, 2026 · @Duc

## Approach

browser-pact is built by one engineer working with coding agents, in eight phases. Each phase ends at a gate: its tests pass in CI on every platform in the matrix. The plan has no calendar yet. Its limits are review time and CI capacity, not typing speed, and neither has been measured. After G1 we estimate the remaining phases from how long Phases 0 and 1 actually took.

**Three rules carry the plan:**

1. **Tests first, one phase at a time.** Each phase opens by writing its gate’s tests from the Technical specification; Phase 0 writes the harness and G1’s tests. “Done” for a feature means its tests pass, not that it looks right.
2. **One stack, one module split.** TypeScript on Node 24, MV3, and the file layout in the Architecture design.
3. **Nothing beyond the 1.0 spec before 1.0.** New features start after Phase 7, so the 1.0 suite stays a clean baseline and every later change can be tested against it.

## Phased plan

**Order:** 0 → 1 → 2 → (3 ∥ 5) → 4 → 6 → 7. Phases 3 and 5 run in parallel: Phase 5 needs only the broker from Phase 1, and Phase 3 needs the input gate from Phase 2 for the agent cursor and field. Phase 4 needs the engine from Phase 2 and the overlay from Phase 3. A gate closes only when its tests pass on the whole CI matrix.

| Phase | Needs | Scope | Exit gate |
| --- | --- | --- | --- |
| 0 Foundations | – | Repository, CI matrix, identity values (extension key, host name, state folder, env prefix); e2e harness and test site; generators for tool schemas and CDP known methods; G1’s tests | G0: harness and CI run on every platform in the matrix; G1’s tests fail only because their features are missing, never from a harness error; the schema check works |
| 1 Transport and authority | 0 | `shared/` protocol, control state machine, executor; broker and broker client with token, agent keys, proofs; service worker Spaces, tabs, ownership, gate, debugger sessions, CDP policy and site scope; local-file guard; overlay shield and basic dock; MCP tools `spaces_*`, `space_*`, `browser_tabs`, `browser_navigate`, `browser_evaluate`, `browser_cdp`, `browser_capabilities` | G1: unit `control`, `executor`, `broker`, `broker-client`, `cdp-scope`, `policy-keys-snapshot`; e2e `isolation`, `cdp-scope`, `close-space`, `foreign-extension`, `local-files` |
| 2 Engine and input gate | 1 | Element resolution, refs and snapshots, settle and waits, input bursts with permits and frame routing, click, type, select, press, hover, scroll, drag, dialog, screenshots, network, console, events, frames, upload, downloads, intercept, emulate, trace, debug, action receipts | G2: e2e `acceptance`, `navigate-input`, `human-input-race`, `input-blocked`, `input-deadline`, `iframes`, `results`, `files`, `emulation`, `emulation-hidpi`, `screenshot-settle`, `preview-capture` |
| 3 Person UI and recovery | 2 | Overlay visuals (edge, cursor, dot field WebGL and 2D), dock drag and tuck, overview with previews and Saved Spaces, toolbar icon and badge, hotkeys, hand-off notifications, checkpoint, restore and reclaim | G3: e2e `overview`, `overview-theme`, `dock-persistence`, `agent-field`, `handoff-notice`, `restore-spaces`; unit `space-recovery`, `recovery-*` |
| 4 Scripts, reports, video | 2, 3 | `browser_run` with child-process sandbox, `browser_report`, `browser_record` with HTML player and ffmpeg export, side panel, demo shop | G4: e2e `report`, `record`, `record-start-restart`, `panel`; unit `run-sandbox`, `report`, `recorder`, `demo-shop` |
| 5 Install, release, updates | 1 | Installer for all browsers and `--host-dir`, doctor, isolated Chrome, release build and workflow with Sigstore attestation, updater with watchdog and rollback, GNOME focus guard, Brave support | G5: unit `install*`, `updater`, `update-*`, `tar`, `prepare`, `release-workflow`, `focus-guard`; e2e `release-smoke`; a real update 0.0.1 → 0.0.2 and a forced rollback |
| 6 1.0 gate | 0–5 | Full CI matrix incl. Brave on macOS, agent benchmark on the benchmark machine, manual scripts, README, INSTALL, SECURITY, CONTRIBUTING, site | G6: every item of the PRD acceptance checklist; a release candidate published |
| 7 Private beta and 1.0 | 6 | Private beta with a small group of people; fixes only, each with a test; no new features | G7: every beta bug fixed or deferred by an explicit decision; the checklist is still green; release 1.0 reaches beta installs through the updater |

The gate lists name the main files, and every remaining test file must pass by G6.

**Change, 2026-12-27:** the owner waived G6 and G7 to release sooner. There is no beta period. Polish of the icon and the Person’s pages comes before 1.0.0, and Windows support after it.

## Risks and dependencies

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Input gate edge cases (permits, iframes, native drags, `INPUT_BLOCKED`) take longer than planned | Phase 2 slips; this is the hardest and most detailed | Open Phase 2 with the input gate; write `acceptance`, `human-input-race`, `input-blocked`, `input-deadline` tests first |
| One reviewer for agent-written code | Review becomes the bottleneck, or defects slip through | Small changes, each tied to named gate tests; spec and standards review on every change before merge |
| Chrome changes behaviour between 125 and current stable | Tests pass on one version and fail on another | Pin a Chrome version in CI; regenerate CDP known methods with `cdp-protocol-diff.mjs --history`; nightly run on current stable |
| Identity values created on the fly | Updates fail verification | Phase 0 sets every browser-pact value in the PRD identity table |
| Linux window and focus behaviour | Wayland and X11 tests flaky | Use this setup (openbox on Xvfb, headless mutter); retry-once with flaky reporting |
| Sigstore and release pipeline | Auto-update cannot be tested until two real releases exist; the updater offers a release only 6 hours after it is published | Cut throwaway releases 0.0.1 and 0.0.2 from our repository in Phase 5 to test update and rollback; plan the 6-hour wait into G5 |
| Scope drifts during the build | Gates keep moving and 1.0 slips | The PRD and Technical specification are frozen for 1.0; new ideas go to the post-1.0 list |
| macOS CI capacity | macOS jobs queue | Shard Linux jobs, keep one macOS e2e job per PR |

**Dependencies:** a GitHub organisation and repository with Actions and attestations enabled (for Sigstore provenance), macOS and Linux CI runners, one fixed runner type as the benchmark machine, Google Chrome and Brave stable, Node 24.15+, ffmpeg on CI for recording tests.

**Verification at each gate:** the gate’s test files pass in CI on every platform in the matrix; no test was skipped, deleted or loosened.
