# 10: G1 gate

**What to build:** The maintainer can show G1 holds: every G1 file passes on the whole CI matrix and Phase 0's G0 check is still green.

Parent spec: `.scratch/phase-1-transport-and-authority/spec.md`.

**Blocked by:** 01, 02, 03, 04, 05, 06, 07, 08, 09

**Status:** done

- [ ] Unit `control`, `executor`, `broker`, `broker-client`, `cdp-scope`, `policy-keys-snapshot` pass on every platform
- [ ] E2E `isolation`, `cdp-scope`, `close-space`, `foreign-extension`, `local-files` pass on the matrix
- [x] `check:g0` passes; tools outside Phase 1 still return the not-implemented marker
- [ ] Phase 0 and 1 start and end dates recorded in the spec
