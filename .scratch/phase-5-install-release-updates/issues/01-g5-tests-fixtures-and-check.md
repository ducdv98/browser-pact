# 01: G5 tests, fixtures and check:g5

**What to build:** Write the G5 unit files (`install*`, `updater`, `update-*`, `tar`, `prepare`, `release-workflow`, `focus-guard`) and the e2e file `release-smoke` first, plus fixtures (fake GitHub, fake verifier, fake extension helpers, hostile archives). Extend `check:g0` to classify G5 files like G1 to G4 and add `check:g5`, which also requires G1 to G4. Tests fail only for missing features, never from a harness error.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] Every G5 file named in the spec exists and fails only because its feature is missing
- [x] `check:g0` classifies G5 files like G1 to G4
- [x] `check:g5` requires the G5 files plus the G1 to G4 gates
