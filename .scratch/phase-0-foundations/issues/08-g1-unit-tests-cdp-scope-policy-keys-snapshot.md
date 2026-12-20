# 08: G1 unit tests for `cdp-scope` and `policy-keys-snapshot`

**What to build:** The G1 unit test files `cdp-scope` and `policy-keys-snapshot`, written from the Technical specification's CDP policy section before the policy exists. They cover the checks in order: method name format, the deny-list with its reasons, local-URL `Page.navigate`, `Tracing.start` keys and categories, site scope for origin-naming methods, and the known-methods list from ticket 03.

Parent spec: `.scratch/phase-0-foundations/spec.md` (section "G1 tests").

**Blocked by:** 03

**Status:** ready-for-agent

- [ ] Every deny-list entry is refused with `CDP_METHOD_DENIED` and its exact reason text; whole denied domains are covered
- [ ] Malformed method names, non-object params and `sessionId` inside params give `BAD_REQUEST`
- [ ] `Tracing.start` accepts only the listed keys and categories (including `-` exclusions)
- [ ] Each site-scoped method is checked against the tab's own site; cookies on a parent domain are refused; unscoped methods of the storage domains are denied unless known to take no site
- [ ] A method absent from the known-methods list is refused with "... is not known to this browser-pact version; update browser-pact."
- [ ] `policy-keys-snapshot` pins the policy's method sets so any change to them is a visible, reviewed diff
- [ ] Running them now fails only because the policy module is missing
