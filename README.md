# browser-pact

browser-pact lets an AI agent, such as Claude Code or Codex, work in the browser you already use, with the accounts you are signed in to. The agent works in its own window. You can watch it, and take over or stop it at any moment.

It is for you if you use an agent that supports MCP on macOS or Linux, with a Chromium browser or with [Firefox](#firefox), and want it to work on sites that need your login: test a web app, fill in a form, collect data, reproduce a bug. It is not for you if you need Windows, Safari or Firefox on macOS, or a browser that hides automation from websites.

![An invoice draft in Fernway Billing. The Agent's labelled red cursor applies a discount, the page glows red, and the Dock offers Take over, Pause, Stop and Side panel.](docs/images/agent-driving.png)

*An Agent prepares an invoice in Fernway Billing. The red edge shows who’s driving. Use the Dock in the corner to take over.*

## How control works

The Agent works in a **Space**: a separate browser window that belongs to one Agent. It opens behind your window where your system allows it, so you can go on working.

- **While the Agent drives**, your clicks and keys on that page are blocked, so that you do not disturb each other. The address bar, the tabs and the toolbar still work.
- **Take over** gives you the page at once and cancels what the Agent had waiting. The Agent cannot take the page back. It goes on only when you press **Give back**, or assign the Space to an Agent in the overview.
- **Pause** makes the Agent wait until you press **Resume**. After two minutes the waiting step fails, and the Agent has to try it again.
- **Stop** cancels what the Agent is doing and gives you the page. Your agent program keeps running, and it can return to that Space. It is told to do so only if you ask.
- **The Agent can ask for you**, for example to sign in or solve a CAPTCHA. The bar then says "Your turn". Press **Give back** when you are done. The Agent can also go on by itself when it thinks you are done; to prevent that, press **Stop** in the side panel.

The buttons are in the Dock, the small bar on each page of a Space. There are also shortcuts, which you can change at `chrome://extensions/shortcuts`:

| Shortcut | What it does |
| --- | --- |
| `Alt+Shift+E` | Take over, or give back |
| `Alt+Shift+S` | Open the overview of all Spaces (so does the toolbar icon) |
| `Alt+Shift+R` | Open the side panel |

A Chromium browser also shows its own bar saying that browser-pact is debugging it. That is expected. Pressing Cancel there counts as Take over. Firefox has [its own shortcuts](#firefox).

## Install

You need:

- macOS, or Linux with a desktop session
- Chrome, Brave, Edge or Chromium, version 125 or later, or Firefox 162 or later on Linux
- Node.js 24.15 or later in the 24 series, or 26 or later
- git, and an agent that supports MCP

**Let your agent do it.** Get the code, start your agent in the folder, and ask it to "set up browser-pact by following INSTALL.md". It will ask you for the one step that only you can do.

```sh
git clone https://github.com/ducdv98/browser-pact.git
cd browser-pact
```

**Or do it yourself**, in the same folder. These steps are for a Chromium browser; for Firefox, follow [Installing for Firefox](INSTALL.md#installing-for-firefox).

1. Run the installer. For another browser, replace `chrome` with `brave`, `edge` or `chromium`. It needs no `sudo`.

   ```sh
   npm ci
   npm run install:host -- --browser chrome
   ```

2. Load the extension. Open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked**, and pick the folder that the installer printed, normally `~/.browser-pact/extension`. The folder is hidden: paste its path with Cmd+Shift+G on macOS or Ctrl+L on Linux.

3. Connect your agent. In this folder, Claude Code finds browser-pact through the `.mcp.json` file that the installer wrote. To use it from any folder, run the `claude mcp add` command that the installer printed. For another agent, add an MCP server with the `command`, `args` and `env` values from `.mcp.json`.

4. Check the result, using the same browser name. Every line should say `ok`; a line that says `fail` tells you what to do. The `Serving browser` line should name your browser.

   ```sh
   npm run doctor -- --browser chrome
   ```

5. Restart your agent and ask for something small: "Open example.com in a Space and tell me what it says."

**Why by hand, and why developer mode must stay on.** browser-pact is not in the Chrome Web Store, so you load it into your browser yourself, from a folder. The browser accepts such an extension only in developer mode. If you turn developer mode off, it can disable browser-pact, also after an update.

## Platforms and browsers

"Tested" means that our automated tests run there. "Untested" means that it should work, but nobody checks it for each change.

| | Google Chrome | Brave | Edge, Chromium |
| --- | --- | --- | --- |
| **macOS 15, Apple silicon** | Tested | Tested | Untested |
| **Ubuntu 24.04, x86_64** | Tested: X11, GNOME Wayland, no visible window | Tested: no visible window only | Untested |
| **Ubuntu 24.04, arm64** | Tested: no visible window only | Untested | Untested |
| **Other macOS versions, Intel Macs, other Linux systems** | Untested | Untested | Untested |

The tests use recent browser versions, not every version back to 125. Chromium installed as a Snap package usually cannot connect.

Firefox 162 or later is supported on Linux only. Its automated tests use Firefox 162.0.2 on Ubuntu 24.04 arm64, on a virtual X11 display; Wayland and real hardware are untested. A Snap package of Firefox, such as Ubuntu's `firefox`, cannot be used.

Windows and Safari are not supported.

## Firefox

Agents work in a separate Firefox profile, the browser-pact profile. You sign in there again, and your own profiles are not read or changed. You load no extension by hand: the [install steps](INSTALL.md#installing-for-firefox) set it up. One installation serves either Firefox or a Chromium browser.

Spaces, the Dock, the overview, Take over, Pause, Stop and Give back work, with these differences:

- The shortcuts are `Alt+Shift+K` to take over or give back, `Alt+Shift+O` for the overview and `Ctrl+Alt+Y` for the side panel.
- Firefox cannot drop all input to a page, so only browser-pact's overlay blocks your clicks and keys. Firefox's own controls, its menu on `Shift` with a right click, and pages that run no extension scripts are not covered.
- A new Space window takes the focus.
- The side panel has only the Controls view, and there are no desktop notifications.
- The Agent has no raw protocol commands, events, tracing, debugger or video recording. HTML5 drag-and-drop does not work, and touch and mobile screens cannot be emulated.
- A program that runs as your user and reads Firefox's environment could get around Take over and Stop.

[Firefox development](docs/Firefox%20development.md) lists every difference and limit.

## What an Agent can and cannot do

**In its Space, an Agent acts as you.** The Space uses your browser profile, so the Agent is signed in wherever you are. In Firefox it uses the browser-pact profile, so the Agent is signed in wherever you signed in there.

An Agent can:

- open websites in its Space, read what you could read there, and click, type, send and buy as you
- run scripts in those pages, and read the page's network traffic and console
- see the names of the other Spaces, and the titles and addresses of their tabs
- save downloads, screenshots and reports to your disk, and upload files from it

An Agent cannot:

- see or operate tabs outside Spaces, or operate a Space that another connected Agent holds
- take back a page after you took over
- close a tab that you opened, or operate it before it has adopted it into its work
- open local files (`file:` addresses) in the browser
- use the browser-pact file tools on hidden folders in your home folder, such as `~/.ssh`, or on most of `~/Library`; you can allow a folder in the settings of the MCP server
- get past a certificate warning; you decide on it

browser-pact hides the passwords, tokens and cookies that it recognises in the network data it gives to the Agent. It can miss some, and it does not hide what a page shows or what a script reads from it.

**The main risk** is a web page that contains text written to mislead the Agent. These limits reduce the damage; they do not make the Agent's judgement safe. So:

- Give narrow tasks, and watch any Space that touches money, email or admin rights.
- Sign in yourself when the Agent asks, instead of giving it your password.
- For sites you do not trust, use a separate browser profile without your logins. These commands start one in Chrome and print how to connect your agent to it. For another browser, add `--browser` and its name (Brave works here only on Linux).

  ```sh
  npm run build
  node scripts/isolated-chrome.mjs try-out
  ```

The limits apply to browser-pact's own tools. They do not limit other tools that your agent has, such as a terminal.

## Privacy

browser-pact has no telemetry, no account and no server of its own. After you install it, it makes one kind of request itself: it asks GitHub for new releases and downloads them. The request holds no token and nothing about you, though GitHub sees your IP address as any website does. You can turn it off (see [Updates](#updates)).

Two other things do leave your machine, as they would without browser-pact:

- The websites that the Agent opens see normal visits from your browser.
- **Your agent sends what it reads to its AI model.** Page text and screenshots from a Space can go to the company that runs the model. Its privacy terms apply.

The parts of browser-pact talk to each other only inside your computer. With a Chromium browser they open no network port. With Firefox, the remote control of Firefox listens on a port that only your computer can reach. Reports, recordings, captures and logs are kept in `~/.browser-pact`, readable only by your user account, unless you or your agent choose another folder.

## Updates

While your browser runs, browser-pact looks for a new release about once a day and installs it when no Agent holds a Space. It first checks that the release was built from this repository, and goes back to the old version if the new one does not start.

To turn updates off, put this in `~/.browser-pact/settings.json`:

```json
{ "autoUpdate": false }
```

If the file already has other settings, add `"autoUpdate": false` to them. To update by hand, run `git pull` in the browser-pact folder and then the two installer commands again. Then press the reload button of browser-pact at `chrome://extensions` and restart your agent. For Firefox, run `npm ci` and `npm run install:host -- --browser firefox` instead, then restart Firefox and your agent.

## Uninstall

1. In the browser-pact folder, run this with your browser's name, once for each browser you installed it for:

   ```sh
   npm run install:host -- --uninstall --browser chrome
   ```

2. In a Chromium browser, remove browser-pact at `chrome://extensions`. For Firefox, close the browser-pact Firefox before step 1; its profile, with your sign-ins, stays in `~/.browser-pact`.
3. If you connected Claude Code for all folders, run `claude mcp remove --scope user browser-pact`. If you connected another agent, remove browser-pact from its MCP settings.

Your logs, reports, recordings, captures and settings stay in `~/.browser-pact`, and so do the separate profiles that you started for sites you do not trust (in `isolated`). Delete that folder if you do not want them. Separate profiles made by earlier builds are in `~/.browser-pact-isolated`; delete that folder too. Uninstalling does not touch your browser profile.

## Known limitations

- The limits of Firefox are [above](#firefox). Some of the points below apply only to Chromium browsers.
- While the Agent drives, only the page is blocked for you. You can still use the address bar, the tabs and the browser's developer tools.
- Websites can detect that the browser is automated.
- browser-pact removes the parts of other extensions that show inside a Space page, such as password manager menus, because Chrome does not allow debugging next to them.
- After the browser restarts, a Space comes back only when you restore it or the same Agent session reconnects. Reports and recordings in progress end. History and half-filled forms are lost, and a Space that you do not reopen is forgotten after 7 days.
- Some embedded pages are out of reach: a frame from another site inside a frame that is itself from another site, and clicks in frames shown in 3D. Some drags between a page and a frame from another site do not work.
- On Linux, Chrome 150 and later brings the Agent's window to the front at each click. If you type in another window of the same browser, you get the focus back at once, but a letter typed in that moment can be lost. On Wayland, Chrome 150 to 160 gives it back only when you type: your first letter is lost. If you change windows in that moment, you can land back in the window you left. If you type in another program on X11, the Agent's window keeps the focus; on GNOME Wayland your program keeps it. An incognito window, or a window of another browser profile, does not get the focus back either, because the extension cannot see it.
- On Wayland, a recording of a Space hidden behind another window has few frames.
- Saving a recording as MP4 or GIF needs ffmpeg. The HTML format does not.
- One browser at a time can serve Agents: the first one you started.

The [full list](docs/Technical%20specification.md#known-limitations-by-design-in-10) is in the specification.

## Documents

- [INSTALL.md](INSTALL.md): the setup steps, written for a coding agent
- [Technical specification](docs/Technical%20specification.md): how everything behaves, with [all the tools](docs/Technical%20specification.md#mcp-tools) and the [security rules](docs/Technical%20specification.md#security)
- [Architecture design](docs/Architecture%20design.md), [PRD](docs/PRD.md) and [Roadmap](docs/Roadmap.md): how it is built, what it must do and what comes next
- [GLOSSARY.md](GLOSSARY.md): what words such as Space, Dock and Hand-off mean
- [SECURITY.md](SECURITY.md): how to report a vulnerability in private, and how to verify a release
- [CONTRIBUTING.md](CONTRIBUTING.md): how to build, test and propose a change
- [Releases](https://github.com/ducdv98/browser-pact/releases) and [issues](https://github.com/ducdv98/browser-pact/issues)

## Licence

[MIT](LICENSE). A release also contains code of other libraries. Their licences are in `THIRD-PARTY-NOTICES.txt` in the release file, and after installation in `~/.browser-pact/current/`.
