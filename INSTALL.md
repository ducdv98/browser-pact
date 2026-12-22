# Installing browser-pact (instructions for a coding Agent)

You are setting up browser-pact for the Person who asked. Follow these steps in order. Stop and ask the Person whenever a step says so.

## Rules

- Never use `sudo`. Never install any software other than browser-pact itself (no browsers, Node, ffmpeg or system packages) without asking the Person first.
- Never touch the browser profile: do not open, copy, edit or delete anything in the browser's user-data folder.
- Write only where the installer writes: the state folder (`~/.browser-pact`), the browser's native messaging folder, and `.mcp.json` in this folder.
- Do not finish until `npm run doctor` reports the extension connected (step 6).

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

## Removing it

`npm run install:host -- --uninstall --browser <browser>` removes what the installer made and the native host registration. It keeps logs, reports, recordings, captures, settings and isolated profiles, and never touches the browser profile.
