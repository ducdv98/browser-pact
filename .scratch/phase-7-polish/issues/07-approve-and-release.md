# 07: Approval and release 1.0.0

**What to build:** The owner approves before-and-after screenshots, and 1.0.0 is published.

**Blocked by:** 01, 02, 03, 04, 05, 06

**Status:** resolved

- [x] Screenshots of every surface, before and after, approved by the owner
- [x] Full CI passes on the commit that is tagged
- [x] `v1.0.0` is tagged and the release verifies

## Comments

2026-12-27: before-and-after screenshots are on a private page for the owner. Local checks on Linux passed (773 unit tests, 50 end-to-end files); hosted CI has not run on these commits. At the release, also change what says that 1.0 is not reached yet: the site, CONTRIBUTING.md, and the version.

2026-12-27: the owner approved the screenshots and the new demo video. `v1.0.0` is tagged on 9509733, where CI run 52141629050 passed all 31 jobs after re-runs of macOS jobs that had got no machine. The release verifies with `scripts/verify-release.mjs`, and the site is published from the same commit.
