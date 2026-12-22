# 19: Final evidence and close G6

**What to build:** `check:g6` passes for the release candidate's commit: every PRD acceptance item has passing evidence, and the maintainer can say that browser-pact is ready for the private beta.

**Blocked by:** 18 (Publish release candidate v0.9.0)

**Status:** ready-for-human

- [ ] All evidence is for the candidate's commit: CI matrix, both benchmarks, seven manual scripts, both fresh-machine installs and the GNOME session
- [ ] An installed v0.0.2 updates itself to the candidate
- [ ] A broken version made by hand is rolled back by the watchdog, without publishing it
- [ ] `check:g6` passes
- [ ] The PRD acceptance checklist is ticked with a pointer to the evidence, and G6 is recorded in the spec
- [ ] If shipped or test code changes, a new candidate is published and its evidence collected again

**Note:** The updater offers a release only 6 hours after it is published. Needs the same machines and credential as tickets 09, 16 and 17.
