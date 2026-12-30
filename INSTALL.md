# Installing browser-pact (instructions for a coding Agent)

You are setting up browser-pact for the Person who asked. Follow these steps in order. Stop and ask the Person whenever a step says so.

For Firefox, read [Rules](#rules) and then follow [Installing for Firefox](#installing-for-firefox) instead of the numbered steps.

## Rules

- Never use `sudo`. Never install any software other than browser-pact itself (no browsers, Node, ffmpeg or system packages) without asking the Person first.
- Never touch the browser profile: do not open, copy, edit or delete anything in the browser's user-data folder.
- Write only where the installer writes: the state folder (`~/.browser-pact`, or the folder you give as `--home`), the browser's native messaging folder, and `.mcp.json` in this folder.
- Do not finish until `npm run doctor` reports the extension connected: in step 6, or for Firefox, which is not running until an Agent uses it, in step Firefox 7.

## 1. Check the requirements

Run these and read the results:

- Platform: `uname -s` must print `Linux` or `Darwin`. Windows is not supported.
- Display (Linux only): `echo "$WAYLAND_DISPLAY$DISPLAY"` must not be empty (Wayland or X11). Without a display a Space window cannot open.
- Node: `node --version` must be 24.15 or later (or 26+). If not, tell the Person; do not install Node yourself.
- Browser: one of Chrome, Brave, Edge or Chromium, version 125 or later. Check with `google-chrome --version`, `brave-browser --version`, `microsoft-edge --version` or `chromium --version` (on macOS use the binary inside the `.app`). If the browser is in an unusual place, set `CHROME_PATH`, `BRAVE_PATH`, `EDGE_PATH` or `CHROMIUM_PATH`. A Snap-packaged Chromium usually blocks native messaging; ask the Person to use another browser.

## 2. Install dependencies

Run `npm ci` in this folder.

## 3. Install

Run `npm run install:host -- --browser <chrome|brave|edge|chromium>` using the Person's browser. For a checkout you are developing, add `--dev`. The command is safe to run again. It refuses, before writing anything, a folder it did not create. If it refuses, report the message to the Person and stop.

## 4. Ask the Person for the one manual step

The browser cannot load the extension for you. Tell the Person to open `chrome://extensions`, turn on Developer mode, choose Load unpacked, and pick the extension folder the installer printed. Wait for them to say it is done.

Tell them too that Developer mode must stay on. The browser can disable an extension loaded this way when Developer mode is off, also after an update.

## 5. Register the MCP server

The installer wrote `.mcp.json` in this folder. To use browser-pact from any folder, run the `claude mcp add --scope user browser-pact -- ...` command the installer printed (ask the Person first, since it changes their user configuration).

## 6. Wait for doctor

Run `npm run doctor -- --browser <same browser>`. Every line must say `ok`. Each `fail` line ends with the next step; do that step and run doctor again. Pass `--home` and `--host-dir` if you gave them to the installer. Do not finish while `Extension connected` fails.

## 7. Ask for a restart

Ask the Person to restart their agent client so the new MCP server loads. Setup is done only after that.

## Installing for Firefox

Agents work in a separate Firefox profile, the browser-pact profile. The Person's own Firefox profiles are not read or changed, and the Person signs in again in the new one. No extension has to be loaded by hand. Follow these steps in order.

### Firefox 1. Check the requirements

- Platform: `uname -s` must print `Linux`. Firefox is supported on Linux only.
- Display: `echo "$WAYLAND_DISPLAY$DISPLAY"` must not be empty.
- Node: `node --version` must be 24.15 or later (or 26+). If not, tell the Person; do not install Node yourself.
- Firefox: `firefox --version` must be 162 or later. A Snap package cannot be used (Ubuntu's `firefox` package is one): it is kept out of the hidden folder that holds the profile. A Flatpak has not been tried. Ask the Person to install another Firefox if needed; do not install it yourself. If it is not on `PATH` or in a usual place, set `BROWSER_PACT_FIREFOX` to the executable for the commands below. The installer remembers it.

### Firefox 2. Install dependencies

Run `npm ci` in this folder.

### Firefox 3. Install

Run `npm run install:host -- --browser firefox`. It writes the native host manifest in `~/.mozilla/native-messaging-hosts`, makes the browser-pact profile in the state folder and writes `.mcp.json` here. Run it again after an update of browser-pact from a version without Firefox support, or when doctor asks.

One installation serves one browser. If the state folder already holds an installation for Chrome, Brave, Edge or Chromium, the installer refuses. Ask the Person, then give Firefox its own folder, and give that folder to every command below:

```sh
npm run install:host -- --browser firefox --home "$HOME/.browser-pact-firefox"
npm run firefox:sign-in -- --home "$HOME/.browser-pact-firefox"
npm run doctor -- --browser firefox --home "$HOME/.browser-pact-firefox"
npm run install:host -- --uninstall --browser firefox --home "$HOME/.browser-pact-firefox"
```

Keep the `--` before the options: without it npm takes them for itself. The installer then names the MCP server `browser-pact-firefox` if `.mcp.json` already has the other one. If it refuses for another reason, report the message to the Person and stop.

### Firefox 4. Let the Person sign in

Run `npm run firefox:sign-in` (a web address may follow after `--`). Firefox opens with the browser-pact profile, without remote control, and may show its welcome screen first. Ask the Person to sign in to the sites the Agent needs, choosing to stay signed in, and then to close every window of this Firefox. Wait for them to say it is done. An Agent cannot use Firefox while this window is open.

If no site needs a sign-in, skip this step.

### Firefox 5. Register the MCP server

As in [step 5](#5-register-the-mcp-server).

### Firefox 6. Check with doctor

Run `npm run doctor -- --browser firefox`. Every line must say `ok`. Each `fail` line ends with the next step. Firefox is not running yet, so doctor does not check the extension.

### Firefox 7. Ask for a restart and run a first task

Ask the Person to restart their agent client. Then create a Space on a page with `spaces_create`: this starts Firefox, and its window takes the focus. Run doctor again; it must report the Session holder running and the extension connected.

To remove it, close the browser-pact Firefox and run `npm run install:host -- --uninstall --browser firefox`. The browser-pact profile, with its sign-ins, is kept in the state folder.

## Removing it

`npm run install:host -- --uninstall --browser <browser>` removes what the installer made and the native host registration. It keeps logs, reports, recordings, captures, settings and isolated profiles, and never touches the browser profile.
