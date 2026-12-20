# 01: G2 tests, test-site pages and check:g2

**What to build:** The twelve G2 e2e files and the unit files (snapshot, selector-errors, receipt, input-deadline, frame-input-routing, drag-paths, focus) exist, written from the Technical specification before any feature. New test-site pages exist: result tables, ambiguous matches (also in frames), console messages, drag and drop (pointer and HTML5, also in frames), upload and download, nested same-origin and cross-site frames, a page whose input Chrome blocks (and in a frame), a render-blocked page, changing waits, popups and dialogs. A `check:g2` command is added and `check:g0` classifies G2 files like G1 files.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [ ] Every G2 e2e and unit file exists and runs
- [ ] Each fails only because its feature is missing, never from a harness error
- [ ] `check:g2` requires all G2 files plus the G1 gate; `check:g0` accepts classified feature-missing failures for G2 files
- [ ] Test-site pages listed above are served on the specified ports
- [ ] No test is skipped or loosened in later tickets
