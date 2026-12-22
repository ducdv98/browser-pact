# browser-pact

browser-pact lets an AI agent, such as Claude Code or Codex, work in the browser you already use, with the accounts you are signed in to. The agent works in its own window. You can watch it, and take over or stop it at any moment.

It is for you if you use an agent that supports MCP on macOS or Linux, and want it to work on sites that need your login: test a web app, fill in a form, collect data, reproduce a bug. It is not for you if you need Windows, Firefox or Safari, or a browser that hides automation from websites.

![A shop page in an Agent's window. The edge of the page glows red, a labelled cursor clicks Add to cart, and a small bar in the corner offers Take over, Pause, Stop and Side panel.](docs/images/agent-driving.png)

*An Agent at work on a demo shop. The red edge means that the Agent is driving; the bar in the corner is yours.*

browser-pact has not reached version 1.0 yet. Expect rough edges.

## How control works

The Agent works in a **Space**: a separate browser window that belongs to one Agent. It opens behind your window where your system allows it, so you can go on working.

- **While the Agent drives**, your clicks and keys on that page are blocked, so that you do not disturb each other. The address bar, the tabs and the toolbar still work.
- **Take over** gives you the page at once and cancels what the Agent had waiting. The Agent cannot take the page back. It goes on only when you press **Give back**, or assign the Space to an Agent.
- **Pause** makes the Agent wait until you press **Resume**. **Stop** ends its task in that Space.
- **The Agent can ask for you**, for example to sign in or solve a CAPTCHA. The bar then says "Your turn".

The buttons are in the Dock, the small bar on each page of a Space. There are also shortcuts, which you can change at `chrome://extensions/shortcuts`:

| Shortcut | What it does |
| --- | --- |
| `Alt+Shift+E` | Take over, or give back |
| `Alt+Shift+S` | Open the overview of all Spaces (so does the toolbar icon) |
| `Alt+Shift+R` | Open the side panel |

The browser also shows its own bar saying that browser-pact is debugging it. That is expected. Pressing Cancel there counts as Take over.

## Install

You need:

- macOS, or Linux with a desktop session
- Chrome, Brave, Edge or Chromium, version 125 or later
- Node.js 24.15 or later in the 24 series, or 26 or later
- git, and an agent that supports MCP

**Let your agent do it.** Get the code, start your agent in the folder, and ask it to "set up browser-pact by following INSTALL.md". It will ask you for the one step that only you can do.

```sh
git clone https://github.com/ducdv98/browser-pact.git
cd browser-pact
```

**Or do it yourself**, in the same folder:

1. Run the installer. For another browser, replace `chrome` with `brave`, `edge` or `chromium`. It needs no `sudo`.

   ```sh
   npm ci
   npm run install:host -- --browser chrome
   ```

2. Load the extension. Open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked**, and pick the folder that the installer printed, normally `~/.browser-pact/extension`. The folder is hidden: paste its path with Cmd+Shift+G on macOS or Ctrl+L on Linux.

3. Connect your agent. In this folder, Claude Code finds browser-pact through the `.mcp.json` file that the installer wrote. To use it from any folder, run the `claude mcp add` command that the installer printed. For another agent, add an MCP server with the command and the setting shown in `.mcp.json`.

4. Check the result, using the same browser name. Every line should say `ok`; a line that says `fail` tells you what to do.

   ```sh
   npm run doctor -- --browser chrome
   ```

5. Restart your agent and ask for something small: "Open example.com in a Space and tell me what it says."

**Why by hand, and why developer mode must stay on.** browser-pact is not in the Chrome Web Store, and the browser lets only you load an extension from a folder. The browser accepts such an extension only in developer mode. If you turn developer mode off, it can disable browser-pact, also after an update.

## Platforms and browsers

"Tested" means that our automated tests run there. "Untested" means that it should work, but nobody checks it for each change.

| | Tested | Untested |
| --- | --- | --- |
| **macOS** | macOS 15 on Apple silicon | Other versions, Intel Macs |
| **Linux** | Ubuntu 24.04 on x86_64 (X11 and GNOME Wayland) and on arm64 (without a visible desktop) | Other distributions and desktops |
| **Browsers** | Google Chrome, Brave | Edge, Chromium |

The tests use recent browser versions, not every version back to 125. Brave is not tested on arm64 Linux or on Wayland. Chromium installed as a Snap package usually cannot connect.

Windows, Firefox and Safari are not supported.

## What an Agent can and cannot do

**In its Space, an Agent acts as you.** The Space uses your browser profile, so the Agent is signed in wherever you are.

An Agent can:

- open any website in its Space, read what you could read there, and click, type, send and buy as you
- run scripts in those pages, and read the page's network traffic and console
- see the names of the other Spaces, and the titles and addresses of their tabs
- save downloads, screenshots and reports to your disk, and upload files from it

An Agent cannot:

- see or operate tabs outside Spaces, or operate a Space that another connected Agent holds
- take back a page after you took over
- close a tab that you opened, or operate it before it has adopted it into its work
- open local files (`file:` addresses) in the browser
- use the browser-pact file tools on hidden folders in your home folder, such as `~/.ssh`, or on most of `~/Library`, unless you allow a folder yourself
- get past a certificate warning; you decide on it

browser-pact hides passwords, tokens and cookies in the network data it gives to the Agent. It does not hide what a page itself shows or what a script reads from it.

**The main risk** is a web page that contains text written to mislead the Agent. These limits reduce the damage; they do not make the Agent's judgement safe. So:

- Give narrow tasks, and watch any Space that touches money, email or admin rights.
- Sign in yourself when the Agent asks, instead of giving it your password.
- For sites you do not trust, use a separate browser profile without your logins. These commands start one and print how to connect your agent to it (not for Brave on macOS):

  ```sh
  npm run build
  node scripts/isolated-chrome.mjs try-out
  ```

The limits apply to browser-pact's own tools. They do not limit other tools that your agent has, such as a terminal.

## Privacy

browser-pact has no telemetry, no account and no server of its own. After you install it, it makes one kind of request itself: it asks GitHub for new releases and downloads them. That request holds no token and nothing about you, and you can turn it off (see [Updates](#updates)).

Two other things do leave your machine, as they would without browser-pact:

- The websites that the Agent opens see normal visits from your browser.
- **Your agent sends what it reads to its AI model.** Page text and screenshots from a Space can go to the company that runs the model. Its privacy terms apply.

The parts of browser-pact talk to each other only inside your computer, and open no network port. Reports, recordings, captures and logs stay in `~/.browser-pact`, readable only by your user account. The log of Agent actions holds the tool, time and result code, not page content.

## Updates

browser-pact looks for a new release once a day and installs it when no Agent holds a Space. It first checks that the release was built from this repository, and goes back to the old version if the new one does not start.

To turn updates off, put this in `~/.browser-pact/settings.json`:

```json
{ "autoUpdate": false }
```

If the file already has other settings, add `"autoUpdate": false` to them. To update by hand, run `git pull` in the browser-pact folder and then the two installer commands again. Then press the reload button of browser-pact at `chrome://extensions` and restart your agent.

## Uninstall

1. In the browser-pact folder, run this with your browser's name:

   ```sh
   npm run install:host -- --uninstall --browser chrome
   ```

2. Remove browser-pact at `chrome://extensions`.
3. If you connected your agent for all folders, disconnect it: `claude mcp remove --scope user browser-pact`.

Your logs, reports, recordings, captures and settings stay in `~/.browser-pact`. Delete that folder if you do not want them. Uninstalling does not touch your browser profile.

## Known limitations

- While the Agent drives, only the page is blocked for you. You can still use the address bar, the tabs and the browser's developer tools.
- Websites can detect that the browser is automated.
- browser-pact removes the parts of other extensions that show inside a Space page, such as password manager menus, because Chrome does not allow debugging next to them.
- After the browser restarts, a Space comes back only when you restore it or its Agent reconnects. History and half-filled forms are lost, and a Space that you do not reopen is forgotten after 7 days.
- Some embedded pages are out of reach: a frame from one site inside a frame from another, and frames shown in 3D.
- On Wayland, a recording of a Space hidden behind another window has few frames.
- Saving a recording as MP4 or GIF needs ffmpeg. The HTML format does not.
- One browser at a time can serve Agents: the first one you started.

The [full list](docs/Technical%20specification.md#known-limitations-by-design-in-10) is in the specification.

## Documents

- [INSTALL.md](INSTALL.md): the setup steps, written for a coding agent
- [Technical specification](docs/Technical%20specification.md): how everything behaves, with [all the tools](docs/Technical%20specification.md#mcp-tools) and the [security rules](docs/Technical%20specification.md#security)
- [Architecture design](docs/Architecture%20design.md), [PRD](docs/PRD.md) and [Roadmap](docs/Roadmap.md): how it is built, what it must do and what comes next
- [GLOSSARY.md](GLOSSARY.md): what words such as Space, Dock and Hand-off mean
- [Releases](https://github.com/ducdv98/browser-pact/releases) and [issues](https://github.com/ducdv98/browser-pact/issues)

## Licence

[MIT](LICENSE)
