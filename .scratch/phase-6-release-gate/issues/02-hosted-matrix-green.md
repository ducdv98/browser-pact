# 02: Hosted CI matrix green

**What to build:** The full CI matrix passes on one commit: Linux x64 and arm64, all display modes, macOS, and Brave on Linux and macOS. Every failure is traced to its cause and fixed in the product, or in the harness when the harness is wrong. The Phase 2 to 5 specs then say what the hosted matrix proved.

**Blocked by:** None (can start immediately)

**Status:** resolved (the owner accepted the changed tests on 2026-12-27)

- [x] Every job of a full run passes on one commit (runs 50987436356 on 7d9064a and 50992285307 on bf5c804; five and two files passed only on retry, see ticket 01)
- [x] Each product defect found has a test that fails without its fix (named in the ticket of each defect, or in the run history of ticket 01; the defects of the first hosted run: `person-focus` for covered windows, `take-over` for the shortcut, `results` for `browser_scroll`, `agent-field` for the field after Take over)
- [x] Jobs finish well inside their time limit (at most 11.9 of 20 minutes in three full runs on c5c37ab)
- [x] The hosted status of G2, G3, G4 and G5 is recorded in the spec of each phase, with the run and the commit
- [x] No test skipped, deleted or loosened without the owner's consent. None was skipped or deleted. Some waits are longer and some expectations changed; Codex named them on 2026-12-26. The owner accepted the table in `for-the-owner.md` on 2026-12-27

**Note:** In progress since 2026-12-22. The findings so far are under "Hosted CI findings" in the spec. The cause of the Wayland focus failures is not confirmed: they do not reproduce locally. A file that passes only on retry belongs to ticket 01.
