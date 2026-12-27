# 07: Approval and release 1.0.0

**What to build:** The owner approves before-and-after screenshots, and 1.0.0 is published.

**Blocked by:** 01, 02, 03, 04, 05, 06

**Status:** ready-for-human

- [ ] Screenshots of every surface, before and after, approved by the owner
- [ ] Full CI passes on the commit that is tagged
- [ ] `v1.0.0` is tagged and the release verifies

## Comments

2026-12-27: before-and-after screenshots are on a private page for the owner. Local checks on Linux passed (773 unit tests, 50 end-to-end files); hosted CI has not run on these commits. At the release, also change what says that 1.0 is not reached yet: the site, CONTRIBUTING.md, and the version.
