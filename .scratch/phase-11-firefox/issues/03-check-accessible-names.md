# 03: Check: `dom-accessibility-api` for Snapshot names

Status: done
Category: enhancement
Blocked by: none
Spec: [../spec.md](../spec.md)

## What to build

On the branch of the Snapshot prototype, replace the walker's own naming code with `dom-accessibility-api`, bundled into the script, and run the same local and public pages again.

## Acceptance

- Missing, extra and renamed elements are written down next to the earlier numbers, with size and time, including the large pages that took 1.4 s and 3.7 s.
- A recommendation to use it or not is given to the owner. If it is not better, the owner decides how names are computed before ticket 09.

## Comments

**2026-12-28.** Recommendation: do not use `dom-accessibility-api`. Branch `prototype/firefox-accname`, `probes/FINDINGS.md`. How ticket 09 computes names is the owner's to decide.
