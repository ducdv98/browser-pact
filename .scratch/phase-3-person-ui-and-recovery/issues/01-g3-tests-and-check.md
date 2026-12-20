# 01: G3 tests, test-site pages and check:g3

**What to build:** Write the six G3 e2e files (`overview`, `overview-theme`, `dock-persistence`, `agent-field`, `handoff-notice`, `restore-spaces`) and the unit files (`space-recovery`, `recovery-*`, card mapping, badge, Dock rules, field maths) first, plus new test-site pages (WebGL unavailable, modal dialog and fullscreen, small viewport). Extend `check:g0` to classify G3 files and add `check:g3`, which also requires the G1 and G2 gates. Tests fail only for missing features, never from a harness error.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Every G3 file named in the spec exists and fails only because its feature is missing
- [ ] New test-site pages exist and are served
- [ ] `check:g0` classifies G3 files like G1 and G2
- [ ] `check:g3` requires the G3 files plus the G1 and G2 gates
