# 06: CDP policy, site scope, `browser_cdp` and `browser_capabilities`

**What to build:** An Agent can send raw CDP commands that pass the policy and probe what works on a tab. Denied, cross-site and unknown methods are refused with reasons. `Input.*` returns `UNSUPPORTED` until Phase 2.

Parent spec: `.scratch/phase-1-transport-and-authority/spec.md`.

**Blocked by:** 05

**Status:** done

- [x] Unit files `cdp-scope` and `policy-keys-snapshot` pass
- [x] E2E file `cdp-scope` passes: own-site reads work, profile-wide and cross-site are refused
- [x] Checks run in the specified order; known-methods list is used
- [x] `browser_capabilities` probes domains with a 60 s timeout
