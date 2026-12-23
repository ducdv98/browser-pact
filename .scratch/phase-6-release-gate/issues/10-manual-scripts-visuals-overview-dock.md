# 10: Manual script runner, Overlay visuals, Overview and Dock

**What to build:** A maintainer on macOS starts a script that sets up the scene, says what to look for, asks for a verdict on each point and records it as evidence. The first two scripts cover the Overlay visuals, and the Overview and Dock.

**Blocked by:** 05 (`check:g6` and the evidence format)

**Status:** ready-for-human (the scripts are done and proven on Linux; the two runs on a Mac are open)

- [x] Scripts end in `.manual.ts`, use the existing e2e harness in headed mode, and never run in the automated suite
- [x] Each point has its own expectation and verdict; a stopped script leaves no passing evidence
- [x] Overlay visuals: edge light, cursor and label, dot field, light and dark pages, reduced motion
- [x] Overview and Dock: keyboard only, both themes, drag and tuck
- [x] Evidence carries the commit, date and platform, and `check:g6` reads it

## How it works

`npm run manual -- overlay-visuals` or `npm run manual -- overview-dock`. The runner is `tests/e2e/manual-script.ts`; the unit tests are in `tests/unit/manual-script.test.ts`.

To add a script, write `tests/e2e/NAME.manual.ts` with a default export `{ item: 'manual-NAME', title, points, run }`. `points` maps each name to what the Person should see. `run` sets up the scenes and calls `check(name, scene?)` once for each point; a scene repeats until the Person answers. `withManualHarness()` gives the headed harness and records the browser version. A script that tests an installed release calls `tested({ browserVersion, commit })` instead.

## Proof

- Runner: the unit tests cover a pass, a failed point, a stop at a question, during the build and after the last answer, a broken scene, a point without a verdict, and the gate's reading of the evidence (macOS passes, Ubuntu does not).
- Scenes: both scripts ran to the end on Linux arm64 (Chromium 161, Xvfb and openbox, a real pseudo-terminal, a temporary evidence folder). Each of the 21 scenes was looked at in screenshots, in light and dark; the paused and reduced-motion dot fields had no changed pixel in a sampled area over about a second. The Overview and Dock points were also worked with key and mouse events of the X server, except the card menu and its dialog, and a tuck at the right edge. This is not gate evidence.

## Defects found and fixed

Tests are in `dock-persistence`.

- While the Agent drove, the Person could not reach the Dock with Tab, and Enter or Space on a Dock button did nothing. The PRD says that the Dock works by keyboard.
- An Agent's click on a point that the Dock covers pressed the Dock button, also when a frame lies under the Dock. The Dock refused the press, but Chrome's clean-up release had no permit and completed the click. A touch sent with `browser_cdp` pressed it too, because a touch permit does not know its place.

## Changes in the overlay (for the ticket on Dock mouse input)

- `overlay.ts`, `filterInput`: a click with `detail` 0 counts as on the Dock when the Dock has the focus. While the gate is armed, keys and such clicks on the Dock are refused. `agentPointers` holds the pointers that the Agent pressed on the Dock, and refuses the rest of such a press; another pointer is not affected. Keys on the Dock do not go on to the page, and a held key does not press again. The Person's Tab goes to `dock.moveFocus()`; a frame sends `dock-focus` through the worker.
- `overlay-dock.ts`: remembers the page's focus (`cameFrom`), gives it back at `gate-focus` and when the Dock hides, and keeps the focus in the Dock when its buttons change. Its buttons have `tabIndex` -1 while the Agent drives or is paused, so the Agent's own Tab passes them.
- `overlay-gate.ts`, `hit`: a point on the Dock belongs to the top document, not to the frame below.
- A mouse press on the Dock still does not take the focus.

## Decisions for the owner to review

- **Tab goes to the Dock while the Agent drives.** Before, the shield dropped it. Alternatives: only the hotkeys and the Overview. Chosen because the PRD asks for a Dock that works by keyboard. The Agent's next key takes the focus back to its field, so a Person who is slow may have to press Tab again. To undo: remove the Tab branch in `filterInput`.
- **A script clears its earlier evidence when it starts.** Alternative: keep it until the new result. Chosen because a stopped script must leave no passing evidence. A committed file comes back with `git restore evidence`.
- **A script stops with an error, and records nothing, when the code or commit changes during the run.** Alternative: record the state at the end, which may not be what was tested.
- **Themes and reduced motion are emulated in the page**, not set in the system. Alternative: ask the Person to change the system settings.

## Left as it is

- An Agent's click on the Dock gives `INPUT_BLOCKED`, whose text guesses at an open Chrome dialog. It is refused, but the reason is wrong.
- A Person's key on a Dock button is dropped while an Agent's action runs, because Chrome blocks all their input then. The hotkey works.
- A touch from `browser_cdp` gets a permit for the place 0,0, so a page may never see it.
- On a busy machine a card can show Preview unavailable for a while. It happened in one run next to the full browser suite, and in none of four runs after it.
- Card pictures in the Overview are cropped a little at the sides, because a window is wider than 16:10.

## Left for the owner

On a Mac with Google Chrome, on the commit of the release candidate with a clean tree, in a terminal (about 15 minutes):

```
npm ci
npm run manual -- overlay-visuals
npm run manual -- overview-dock
npm run check:g6
```

Then commit `evidence/manual-overlay-visuals.json` and `evidence/manual-overview-dock.json`. Answer `n` for a point that is not as described; the run goes on and is recorded as failed.
