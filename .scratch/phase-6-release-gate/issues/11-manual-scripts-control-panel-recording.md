# 11: Manual scripts: control, side panel and recording

**What to build:** A maintainer tries Take over, Give back and Hand-off with a real mouse and keyboard, and tries the side panel, a Repro report and a recording on the demo shop.

**Blocked by:** 10 (Manual script runner, Overlay visuals, Overview and Dock)

**Status:** ready-for-human (the scripts are done and worked through on Linux; the two runs on a Mac are open)

- [x] The control script covers Take over during typing, Give back, Pause, Stop, a Hand-off with its notification, and the hotkeys
- [x] The control script includes a Space fully covered by another window
- [x] The demo shop script reproduces a planted bug, exports the report and plays the recording
- [x] Both scripts record a verdict for each point as evidence

## How it works

`npm run manual -- control` (14 points) and `npm run manual -- demo-shop` (12 points). The Person uses their own mouse and keyboard. The script sets up each scene, says what to do and what should be seen, and asks for a verdict. Where it can, it prints a line "The script sees: …" at each change, for example who has control. That line never sets a verdict.

- `control`: the Agent types a text again and again. The Person tries the Shield, Take over, their own input, Give back, Pause and Resume, the three hotkeys, a Space fully under their own window, Notify me, the notification of a Hand-off, the Hand-off on the page, and Stop.
- `demo-shop`: the Agent reproduces SHOP-44. The Person tries the side panel (Repro, Network, Console, Controls), Copy bug report, Save as evidence and the exported report, the look of a page that is being recorded, Stop recording, and the player.

Shared: `tests/e2e/manual-tools.ts` (give the Space to the Agent or the Person from any state, place windows, open the Person's own window) and two pages in `test-site/`.

Changes to `tests/e2e/manual-script.ts`: `check()` takes a third argument, the state to show; a scene gets a signal that the Person has answered; a state that cannot be read is shown as such and leaves the question open; a Person who stops does not wait for a scene that hangs; and a line printed during a question goes above it and keeps what the Person typed.

## Proof

- Unit tests in `manual-script`: a scene ends with the answer; a state is shown once for each change and never becomes the verdict; a state that cannot be read is shown and can still be judged; stopping does not wait for a hanging scene.
- Both scripts ran to the end on Linux arm64 (Chromium 161, Xvfb and openbox, a real pseudo-terminal, a temporary evidence folder), worked with mouse and key events of the X server, not with a debugging connection. The scenes were looked at in screenshots. `overview-dock`, which now uses the shared helper, ran to the end too. This is not gate evidence.
- Both scripts ended with `fail` here, because of defects below: `control` for Pause and Resume and for the side panel hotkey, `demo-shop` for the first picture of the recording. "Your window over the Space" was answered with yes to go on, but on Linux the Space came to the front, so it fails there too.
- A click on the notification brought the Space to the front.
- Two Codex reviews (Standards, Spec). Fixed after them: a closed window or a failing shop no longer ends the run without a verdict; an old request no longer counts for a new round; the shop window is not brought to the front in each round; the player of the Stop recording button is the one that is played; Pause shows whether the typing was broken off; the covered Space and the macOS notification settings are in the text.

Not checked here: macOS, Google Chrome, notifications shown by the system (Chrome showed its own), a window that Chrome treats as covered, a real hand on a mouse, and how the texts fit the macOS dialogs.

## Defect found and fixed

- The table headings of a report broke inside a word in the side panel ("Stat us", "Tim e"). Test: `panel`.

## Defects found and left open

- **Pause breaks off the typing of the Agent.** The specification says that the action in flight continues at Resume. `browser_type` instead ends at once with `USER_IN_CONTROL` ("The Person took control of this Space"), and after Resume the rest of the text is never typed (3 of 3 tries). The cause is `watchControl` in `mcp/engine.ts`, which lets a pause pass only inside `browser_run`. "Pause and Resume" fails until this is fixed or the specification is changed.
- **The side panel hotkey is not set.** Chromium 161 on Linux gives no key to `open-panel`: `chrome.commands.getAll()` returns an empty shortcut. A small test extension got no key for Alt+Shift+R and Alt+Shift+P either, but did for K and Y. The `panel` test sends the command itself, so it cannot see this. On macOS it is not known; the script prints the key that Chrome has set. Another key changes the PRD, so it is the owner's decision.
- **A recording starts with the overlay in its first picture.** `mcp/record-tool.ts` starts the screencast before the overlay is hidden. The first frame, about 100 ms, shows the edge light, dots and Dock, and the player shows it until Play is clicked. Seen in 3 of 4 recordings in a probe, and in the last run of `demo-shop`. Keeping only the last frame before the change, or starting the screencast again after it, did not remove it reliably. The point "Play the recording" can fail because of it.
- **On X11 and Wayland each click of the Agent brings its window to the front** (`activateBeforePress` in `focus-client.ts`) and takes the keyboard from the Person: words typed in another window can be lost. macOS does not take this path. The documents do not mention it.
- **Take over while the Agent looks up an element can answer `ELEMENT_NOT_FOUND`** instead of `USER_IN_CONTROL`. Seen twice in one run. From the code, `resolve` in `mcp/engine.ts` drops every error of the lookup except a bad selector.
- **During a recording the Dock can appear without a mouse move.** It came back while the mouse rested on the page. The probable cause is the `pointerover` that Chrome sends when the page changes under the mouse; not proven.
- One click on the Dock during typing is ticket 23. Here it took 1 to 17 clicks. The points ask for one.

## Decisions for the owner to review

- **The scripts describe the correct behaviour, also where a defect is known.** A run on a Mac before ticket 23 is fixed will probably fail. Alternative: softer texts, which would hide the defects.
- **Three points go beyond the ticket:** the Person's input while the Agent drives, the Console and the Network view. To undo: remove the point and its `check()`.
- **The exported report is shown on a small page** with the text of `report.md` and its pictures, because a browser does not lay out Markdown.
- **The Agent is scripted**, not a model, so each run shows the same thing.

## Left for the owner

After ticket 23 and the decisions on Pause, the hotkey and the first picture of a recording, on a Mac with Google Chrome, on the commit of the release candidate with a clean tree, in a terminal beside the browser windows (estimate: 15 minutes for `control`, 10 to 15 for `demo-shop`). Quit your own Chrome first, so that the notification cannot go to the wrong one; that is a precaution, not a known problem.

```
npm ci
npm run manual -- control
npm run manual -- demo-shop
npm run check:g6
```

Then commit `evidence/manual-control.json` and `evidence/manual-demo-shop.json`. Copy bug report replaces what is on your clipboard.
