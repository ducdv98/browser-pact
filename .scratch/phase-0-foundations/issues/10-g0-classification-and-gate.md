# 10: G0 failure classification and gate check

**What to build:** The maintainer can prove G0 holds. A script runs the G1 test files and labels each failure "feature missing" (a planned module not found, the `INTERNAL: Not implemented in this build.` marker, or an assertion against placeholder behaviour) or "harness error" (the harness error type, or any failure before the first tool call). It runs in the pull-request tier on every platform and passes only when no failure is a harness error.

Parent spec: `.scratch/phase-0-foundations/spec.md` (sections "G1 tests", "CI"; Testing seam 3).

**Blocked by:** 05, 06, 07, 08, 09

**Status:** ready-for-agent

- [ ] The script prints a table of G1 files and failures with their label
- [ ] It exits non-zero when any failure is a harness error, or when a G1 file is missing, skipped or passes unexpectedly
- [ ] Unit tests cover the classification with recorded examples of each kind of failure
- [ ] The step runs on every pull-request platform and is green
- [ ] G0 holds: harness and CI run on every platform in the matrix, G1's tests fail only for missing features, and the schema check works; record the dates Phase 0 started and ended in the ticket's comments
