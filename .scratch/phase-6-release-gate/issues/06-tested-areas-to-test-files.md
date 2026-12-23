# 06: Map tested areas to test files

**What to build:** A maintainer can see that every area the Technical specification says is tested has a test file. Areas without one get a test, and the documents state the real number of files.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] Each unit and e2e area in the Technical specification is mapped to its test files, and the map is checked by a test
- [x] Each area without a test gets one
- [x] No file is split or merged to reach a count
- [x] The file counts in the PRD and Architecture design match the suite, and a test keeps them equal

## Evidence

- `npm test` passes with 58 unit files. The new end-to-end test and the Wayland run used Chromium on arm64 Linux; hosted CI was not run.
- The map is `tests/areas.ts`; `tests/unit/tested-areas.test.ts` checks it against the area lists of the Technical specification and against the files. Each fault was tried once and named by the check: a new file without an area, an area without a file, a file that does not exist, a wrong count.
- Two areas had no real test. `tests/unit/path-guard.test.ts` covers the host file rules, except the two cases in defects 1 and 2 below, where the product does not do what the specification says; each covered rule was broken once and at least one test failed (the state folder has two layers, so both had to be broken). `tests/e2e/isolated-profile.test.ts` covers "isolated profile shares nothing"; it failed with a shared state folder, and with a shared profile the second browser did not start.
- The GNOME focus guard is tested by `tests/e2e/spaces-create.test.ts`, but only on the Wayland run: there it passed with the guard and failed without it.

## Decisions for the owner to review

- **The unit areas of the specification are a list with names, and new areas were added** (unit: keys and emulation, tab authority, Dock, doctor, identity, focus guard, MCP log, tool schemas, demo shop, benchmarks, documents, test tools; end to end: Spaces and control, scripts, test tools). A test can read names from a list but not from a paragraph, and several files tested something that no area named. Alternative: keep the paragraph and keep names only in the map, where they could drift apart. Undo: restore the paragraph and drop the comparison with the specification.
- **The map is one file with one test file per line, not a comment in every test.** Two branches that add a file rarely touch the same line, and the whole map can be read at once. The counts in the PRD and the Architecture design still conflict when two branches add files; the test then says the right number.
- **"7 manual scripts" is compared with the `manual-*` checks of the gate, not with the files**, because five scripts belong to other tickets and are still to be written. `tests/unit/manual-script.test.ts` checks that each script belongs to a check.

## Left for the owner

Gaps that ticket 04 closes: focus after clearing a field, blocked input, waitForText, full-page screenshots.

Weak spots that the reviews found in existing tests; each area still has a test:

- `take-over` (e2e) starts the control shortcut by its command, so a wrong key binding would pass.
- `results` (e2e) changes the address and the title together, so it does not show that each is reported alone.
- `drag-paths` counts the points between start and end without checking where they are.
- `demo-shop` checks the switch of SHOP-57, not the badge in the page.
- The network limit of the `browser_run` sandbox is tested only on Node 25 and later; on Node 24 that check is left out.

Defects found and not fixed here, because this ticket changes no product code:

1. A write follows a link whose target does not exist yet. With `overwrite`, a trace saved to a link to `~/.ssh/planted` created that file. Confirmed in the browser. The same holds for a missing folder below a link into the `.git` folder of a project; seen only in `checkHostPath`.
2. Raw `DOM.setFileInputFiles` accepts a folder that contains the home or state folder, against the Technical specification. The command was accepted in the browser; that the page can read files that way was not shown. This rule has no test yet.
3. `scripts/isolated-chrome.mjs` stays open with its browser after it reports "The Broker did not report the extension within 30 seconds".
4. The specification does not say whether `BROWSER_PACT_ALLOW_PATHS` permits writing to a dot folder. Today it permits reading only.
