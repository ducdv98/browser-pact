# 01: G4 tests, fixtures and check:g4

**What to build:** Write the four G4 e2e files (`report`, `record`, `record-start-restart`, `panel`) and four unit files (`run-sandbox`, `report`, `recorder`, `demo-shop`) first, plus any test fixtures they need. Extend `check:g0` to classify G4 files like G1 to G3 and add `check:g4`, which also requires the G1, G2 and G3 gates. Tests fail only for missing features, never from a harness error.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [ ] Every G4 file named in the spec exists and fails only because its feature is missing
- [ ] `check:g0` classifies G4 files like G1 to G3
- [ ] `check:g4` requires the G4 files plus the G1, G2 and G3 gates
