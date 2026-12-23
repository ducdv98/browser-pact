# 16: Focus guard in a real GNOME Wayland session

**What to build:** On a real GNOME desktop, a Space opens behind the Person's window, and their own focus setting is unchanged afterwards.

**Blocked by:** 05 (`check:g6` and the evidence format)

**Status:** ready-for-human (the script is done and proven in a nested GNOME compositor; the run on a real GNOME desktop is open)

- [ ] A Space opened while the Person types in another window does not take the focus
- [ ] The Person's `focus-new-windows` value is the same before and after, also when the Broker is killed during the change
- [ ] With the focus guard turned off in the settings, the desktop setting is never touched
- [ ] The Agent can click, type and take a screenshot in the covered Space
- [ ] The result is recorded as evidence; each defect gets a test and a fix

**Note:** Needs the owner's GNOME Wayland machine. Everything else is prepared; see `## Left for the owner`.

## How it works

`npm run manual -- gnome-session` (`tests/e2e/gnome-session.manual.ts`, with `tests/e2e/gnome-setting.ts`):

1. It refuses, before it changes or deletes anything, when this is not a GNOME Wayland session with GNOME Shell, or when gsettings or Chrome is missing. The message says what to do.
2. It says which setting it changes, shows the command that puts it back by hand, and waits for Enter.
3. It starts a new Chrome with an empty profile. The Person types in their own text editor, twice for 20 seconds, while Spaces open and the Agent clicks, types and takes pictures behind it. These are the only two questions.
4. It decides four points itself: the setting became `strict` and came back; the Agent's work arrived in the covered Spaces; a killed Broker is repaired by the next one; with the guard off there is no call of gsettings.
5. It writes `evidence/gnome-session.json`.

The Broker of the test browser runs with another home folder, where gsettings would read other settings than it writes. So it finds a small gsettings command first on its path, which works on the settings of the session and writes down each call.

A process of its own puts the setting back when the script ends, however it ends. After a kill it watches for 5 more seconds, because the Broker may still be at work.

The gate names this check `gnome-session`, beside the seven `manual-*` checks for macOS, so the number of manual scripts stays seven.

## Proof

- `tests/unit/gnome-setting.test.ts`, with a fake gsettings: the setting comes back after a normal end, SIGINT, SIGTERM, SIGHUP and SIGKILL, also when it changes once more afterwards; every refusal.
- `tests/e2e/gnome-session.test.ts`, on headless mutter as in CI: the whole script passes. On other displays: the Broker never calls gsettings.
- By hand on headless mutter (Linux arm64, Chromium 161): 179 of 179 keys, typed through the compositor in another program, arrived there while 6 Spaces opened and the Agent worked in 2 of them. The command itself in a pseudo-terminal, with a fake gsettings: a refusal, Ctrl+C at the warning and in a scene, SIGKILL, SIGTERM, SIGHUP and a full run. The setting came back each time, no process stayed, and no stopped run left evidence. As the fake setting did not reach mutter, the full run failed with every Space in focus, as it should.

Not proven: GNOME Shell itself (its messages, animations and extensions), dconf as the store of the setting, a real keyboard, Google Chrome, and the two verdicts of a Person. No evidence from here is committed.

## Defects found and fixed

- **After two clicks of an Agent in covered Spaces, new Spaces took the focus again.** Refused activations and refused leases shared one counter, so the guard went off until the next Broker. They are counted apart now, and only two refused leases in a row stop the requests.
- **A Saved Space that an Agent got back, for example after a browser restart, opened without the guard.**
- **A crashed change was never undone when the guard was turned off, or the session was X11, at the next start.** Such a change is now undone; with no change left behind, gsettings is not called.
- **A failed restore lost the Person's value,** at a repair and at the next lease. The record now stays until the value is back.
- **A change that took effect but reported an error stayed.**
- **With three or more windows at once, one could open between two leases** and take the focus. A request that loses its turn waits again now.
- **A second Broker undid the change of the one that serves,** because it repaired before it knew that it does not serve.

Tests: `focus-guard` (unit) and `gnome-session` (e2e).

## Review

Codex reviewed the diff on both axes. Fixed: the last two defects above; the script changed a `strict` setting before the Person agreed; an early `n` could be replaced by a later `y`; an empty process id file could make the script signal itself; the point with the guard off did not count calls during the start. Not changed:

- *Killing the whole systemd scope of the terminal also ends the process that puts the setting back.* A process inside the scope cannot prevent this. The warning says so and shows the command.
- *A Broker killed while its gsettings command still runs could leave `strict`.* The command takes some milliseconds and the next Broker starts about a second later.
- *Evidence from the headless test would pass the gate.* The test writes it to a temporary folder, and the command refuses there. This holds for all manual scripts.
- *`manual-control` and `manual-demo-shop` have no script here.* Ticket 11 adds them.

## Decisions for the owner to review

- **Open: an Agent's click takes the focus from another window of the same browser.** On Wayland the extension asks for the focus of the Space before each press. GNOME refuses when the Person types in another program, but grants it when they have just typed in the same browser. On headless mutter, of 80 keys typed in a page of the test browser, the 40 after the Agent's first click did not arrive; they did not reach the Agent's field either. Opening a Space does not do this. Not changed, because the Technical specification describes the request. Proposed: ask only on X11 (`activateBeforePress` in `focus-client.ts`); the clicks here worked without the focus. This needs a full Wayland run of the e2e suite.
- **The script uses a text editor, not a second browser window,** because of the point above. The evidence says nothing about that case.
- **A Person whose setting is already `strict` gets `smart` during the script,** because the guard has nothing to do otherwise. Alternative: refuse. The script says so before it starts.
- **The setting is written, not reset.** A Person who never set it has the default value written down as their own afterwards. The guard has always done the same.

## Left for the owner

About 5 minutes, on a machine with GNOME on Wayland. On Ubuntu, choose "Ubuntu" and not "Ubuntu on Xorg" with the gear at the login screen. You need Google Chrome, Git, Node 24.15 or later, and gsettings and gdbus, which Ubuntu has (`sudo apt install libglib2.0-bin`). Stop Agents that work in your own browser.

In a terminal on that desktop, not over SSH, on the commit of the release candidate with a clean tree:

```
npm ci
npm run manual -- gnome-session
```

1. Read the warning, open a text editor, and press Enter. A new Chrome window opens.
2. Go to your editor, make it as large as the screen and type for about 20 seconds. Go back to the terminal and answer: `y` if every letter arrived and nothing came in front, otherwise `n`.
3. Do the same once more for the second question.
4. Wait about 20 seconds. The script does the rest, closes Chrome and says that your setting is as before.

Then commit the result, also when it says Failed, and send the text of the terminal with a failure:

```
git add evidence/gnome-session.json
git commit -m "Record the GNOME session"
```

If the script or its terminal is killed, check the setting with `gsettings get org.gnome.desktop.wm.preferences focus-new-windows`; the warning at the start shows the command that puts it back. A folder `/tmp/bp-e2e-*` can stay. It holds only the test profile.
