# 08: G1 unit tests for `cdp-scope` and `policy-keys-snapshot`

**What to build:** The G1 unit test files `cdp-scope` and `policy-keys-snapshot`, written from the Technical specification's CDP policy section before the policy exists. They cover the checks in order: method name format, the deny-list with its reasons, local-URL `Page.navigate`, `Tracing.start` keys and categories, site scope for origin-naming methods, and the known-methods list from ticket 03.

Parent spec: `.scratch/phase-0-foundations/spec.md` (section "G1 tests").

**Blocked by:** 03

**Status:** done

- [x] Every deny-list entry is refused with `CDP_METHOD_DENIED` and its exact reason text; whole denied domains are covered
- [x] Malformed method names, non-object params and `sessionId` inside params give `BAD_REQUEST`
- [x] `Tracing.start` accepts only the listed keys and categories (including `-` exclusions)
- [x] Each site-scoped method is checked against the tab's own site; cookies on a parent domain are refused; unscoped methods of the storage domains are denied unless known to take no site
- [x] A method absent from the known-methods list is refused with "... is not known to this browser-pact version; update browser-pact."
- [x] `policy-keys-snapshot` pins the policy's method sets so any change to them is a visible, reviewed diff
- [x] Running them now fails only because the policy module is missing

## Comments

- The tests define the Phase 1 seam in `extension/src/background/cdp-policy.ts`. `checkCdpPolicy(method, params, currentTabUrl)` returns the permitted parameters or throws an error with a code and message. `CDP_POLICY_KEYS` exposes the policy's method and domain sets for the snapshot.
- The two unit files were run locally and each exited with `ERR_MODULE_NOT_FOUND` for `cdp-policy.ts`. `npm run typecheck` passed. The assertions await the Phase 1 policy module, and the CI matrix was outside this local run.
