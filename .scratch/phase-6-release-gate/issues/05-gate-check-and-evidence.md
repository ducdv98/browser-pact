# 05: `check:g6` and the evidence format

**What to build:** A maintainer runs one command and sees every item of the PRD acceptance checklist as pass, fail, missing or stale for the current commit, each with a pointer to its evidence. Items proven by CI are read from the hosted run; the others come from evidence files.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] `check:g6` lists every acceptance item and exits with an error unless all pass
- [x] Evidence is one small JSON format: item, verdict, commit, date, platform, browser version, measurements and source
- [x] Missing, failing and malformed evidence fails its item; an unreadable CI result counts as missing
- [x] Evidence from another commit is stale if shipped or test code changed since; changes to evidence, documents or the site alone do not make it stale
- [x] Evidence with user names, home paths, tokens or page data is refused
- [x] The verdicts come from a pure function, unit-tested with fixture evidence for each case in the spec
- [x] The input-isolation counts appear in the output

## Evidence

- `tests/unit/check-g6.test.ts` covers every box except the last with fixture evidence, a temporary repository and a stand-in for `gh`.
- `tests/e2e/acceptance.test.ts` now prints `input-isolation {"personClicks":10001,"personEventsLanded":0,"agentKeys":60,"agentKeysLanded":60}` before its assertions, which are unchanged. The gate reads this line from the hosted log of all eight e2e platforms. Seen in a local run; no hosted run has it yet.
- `check:g6 -- --run 51036038677`, run on a checkout of f627d87, reported the unit tests, e2e tests and CI matrix as pass and the input isolation as missing, because that run is older than the line.

## How to use it

- `npm run check:g6` judges HEAD. It takes the newest finished nightly or manual CI run for the same code; `-- --run ID` names another one.
- Evidence is `evidence/<item>.json`. The item names, targets and required platforms are in `scripts/g6-checks.ts`.
- Scripts call `recordEvidence({ item, verdict, browserVersion, measurements, source })` from `scripts/evidence.ts`. A Person uses `npm run evidence -- --item ID --verdict pass --browser VERSION --source TEXT --measure NAME=VALUE`.

## Decisions for the owner to review

- **Seven manual scripts, the GNOME session and the whole CI matrix are a seventh item.** The PRD checklist has six items and does not name them, but ticket 19 needs them. Alternative: show them without failing the gate. Undo: remove the last entry of `gateItems`.
- **The e2e item needs all eight platforms of the full matrix,** also arm64, bare Xvfb and Brave, because the Technical specification asks for Brave. Alternative: only the four that the PRD names. Undo: shorten `e2ePlatforms`.
- **Input isolation must hold in every attempt.** A click that landed in a failed first attempt fails the item even if the retry passed. Alternative: count only the passing attempt. Undo: judge only the last report of each platform in `isolationHolds`.
- **Changes to documents or the site never make evidence stale,** as this ticket says. So `manual-site` stays valid after a change in `site/`, and the install trials after a change in `INSTALL.md`. Repeat those by hand after such a change. Alternative: make these checks stale on those files.
- **`check:g6` is its own script** and not a mode of `check-g0.ts`, which runs test files. Undo: none needed.
- **User names** are recognised only when they belong to the account, machine or Git identity that writes or checks the evidence. Page text without a link or tag is not recognised; read evidence before committing it.
