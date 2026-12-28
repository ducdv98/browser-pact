# Firefox support

Status: ready-for-agent

## Problem

browser-pact drives only Chromium browsers, because it works through `chrome.debugger`, which Firefox does not have. A Person who uses Firefox cannot have an Agent work in a signed-in Firefox with browser-pact's control guarantee.

## What the Person gets

- A separate Firefox profile, the **browser-pact profile**, where they sign in once.
- Agents work in Spaces in that profile. Take over, Pause, Stop, Give back, Assign, Hand-off, the Dock, the overview and the side panel behave as in Chrome.
- While the Agent drives, the Person's clicks and keys on that page are blocked.
- Their everyday Firefox profile is never touched.

## Decisions (owner, 2026-12-28)

- **Goal:** an Agent works in a signed-in Firefox. Cross-browser testing is not the goal. Safari stays out.
- **Order:** before Windows support, which comes before approval of risky steps.
- **Guarantee:** Take over and Stop are enforced, the Person's input is blocked while the Agent drives, and the everyday profile never gets a remote-control port.
- **Route:** a browser-pact profile driven over WebDriver BiDi.
- **Session holder:** a small separate process starts Firefox and holds its BiDi session. The broker connects to it. The extension approves every Agent command before the holder carries it out.
- **Engine:** the tools use one browser-driver interface, with a Chrome and a Firefox implementation. Chrome's protocol is not translated.
- **Sign-in:** the Person signs in with the browser-pact profile opened without remote control, then closes it. After that, the first Agent tool that needs Firefox starts it.
- **Tools:** all but `browser_cdp`, `browser_trace`, `browser_debug` and `browser_record`. Emulation only as far as Firefox supports it. Agent clicks use a mouse pointer; a click lost to the Person's mouse is reported as interrupted.
- **Labels:** the Snapshot computes accessible names with our own code, extended for the known gaps (such as text that only names an inner element). No full W3C naming implementation, and not `dom-accessibility-api`, which did not help (ticket 03).
- **Focus:** a new Firefox window takes the focus, by every route tried. Accepted for the first release and documented; the GNOME focus guard is to be tested with Firefox.
- **Clicks:** a click is sent as one step under one permit (ticket 01).
- **Platforms:** Linux only, Firefox 162 or later. macOS follows once checked on a real Mac.

## What the prototypes showed

Details, limits and sources are in [notes.md](notes.md). Code: branches `prototype/firefox-gate` and `prototype/firefox-snapshot`; never merge them.

- A page-level Shield kept the Person's input out, including iframes, scrolling and drags. It needs the top-layer blocker, and must not cancel the Person's `pointerdown`.
- Agent mouse clicks landed 100 of 100 with the Person's mouse still or moving, 97 at 5 clicks a second, 65 at full speed.
- A second connection is refused a BiDi session while one is held, and after its socket drops. The holder cannot reconnect either.
- `webExtension.install` loads an unsigned extension for that run, and its native messaging works.
- A DOM-built Snapshot missed 21 of 7,422 actionable elements on public pages. Names differed on 2,240.

## Design

### Processes

| Process | Started by | Does |
| --- | --- | --- |
| MCP server | the Agent client | Tools and the browser-driver interface. Starts the holder if Firefox is not running |
| Session holder (new) | the first MCP server that needs Firefox | Starts Firefox, holds the BiDi session, installs the extension, carries out what the broker sends |
| Broker | Firefox, as the extension's native host | As today, plus the link to the holder |
| Extension | loaded by the holder each start | Spaces, control state, command queue, policy, Shield, Dock, overview, side panel |

A command goes MCP server → broker → extension (check) → broker → holder → Firefox. The holder sends nothing to a page on its own.

### Session holder

- Starts Firefox with the browser-pact profile and a free loopback port, and takes the BiDi session at once. If the session is refused, it ends Firefox and reports why. It never drives a Firefox it did not start.
- Accepts only the broker that belongs to the Firefox it started: it gives Firefox a random secret in the environment, which the native host inherits. The secret is never written to disk.
- Only one holder runs per state folder, also when several MCP servers ask at once.
- Exits when Firefox exits. It has no updater; it changes only when Firefox is next started.
- Is kept small: no Space, ownership or control logic.

### Browser-driver interface

One interface for what the tools need from a browser: navigate, evaluate, frames, snapshot, input, screenshot, network, console, dialogs, files, downloads, interception, emulation. The Chrome implementation is today's code moved behind it, with no change in behaviour: all existing tests pass unchanged.

### Control and input

- The extension's checks and queue are the same in both browsers.
- Firefox has no way to drop all input to a page, so the Shield alone blocks the Person's input, also during an Agent step, under permits.
- The holder sends one input step per command, so that Take over and Stop take effect between steps.
- A press that arrives without its click is reported as `INPUT_INTERRUPTED`.

### Snapshot

A script in each frame, run in a BiDi sandbox so that page code cannot change it, returns the node shape `mcp/snapshot.ts` already takes. Refs stay the same across snapshots until the page navigates. Closed shadow roots and the parts inside native controls are not reported; the documentation says so.

### Starting and sign-in

- The installer takes `firefox` as a browser: it writes the native host manifest and creates the browser-pact profile.
- A command opens that profile without remote control for signing in.
- If that window is still open when an Agent needs Firefox, the tool fails and asks the Person to close it.

### Failures

- Holder gone while Firefox runs: Agent commands are refused, the Shield comes down, and the Person is told to restart Firefox.
- Firefox closed: as a browser restart today, with Saved Spaces.
- Broker restart, extension reload or update: the broker reconnects to the holder. Firefox keeps running.

## Defaults chosen while writing (accepted by the owner, with the limits, 2026-12-28)

- `browser_events` is left out too: it reads what `browser_cdp` turns on.
- A left-out tool stays listed and answers with a clear "not available in Firefox" error; `browser_capabilities` names them.
- One installed instance serves one browser, as today.
- The environment secret is the only thing that ties the broker to the holder. See Limits.
- Firefox is found by its usual install locations, with a setting for another path.

## Limits to state in the documentation

- Sites can see that Firefox is automated (`navigator.webdriver`), and some may refuse to work.
- **A hostile local process is not stopped.** One that can read another process's environment could talk to the holder directly, around Take over and Stop. One that connects to the port before the holder does gets the session; the holder then ends Firefox. Agents that use browser-pact's tools are fully held to the guarantee.
- The Person signs in again in the browser-pact profile.
- A lost session needs a Firefox restart.
- Creating or restoring a Space brings its window to the front.

## To verify early

Each could change the design. Check them before building on it.

- The Shield as an extension content script, with the overlay's closed shadow root and top layer.
- Permits across the longer path: extension → broker → holder → Firefox.
- A desktop with a window manager and Wayland, with a real mouse and keyboard.
- Whether the GNOME focus guard keeps a new Firefox window in the background.
- Opening the side panel with `sidebar_action`; previews and captures without offscreen documents.
- Detecting input that Firefox drops while its own dialog covers a tab (`INPUT_BLOCKED` today).
- Whether signing in without remote control keeps the session on sites that check for automation.
- Snapshot speed on the large pages where the prototype took 1.4 s and 3.7 s.

## Acceptance

- All existing unit and end-to-end tests pass for Chrome. No test is skipped, deleted or loosened.
- End-to-end tests for every included tool and every control action pass against Firefox on Linux in CI.
- The input-race measure holds in Firefox: no human click reaches the page during an Agent typing burst, and all Agent keys land.
- On the prototype's pages, no actionable element is missing from the Snapshot apart from closed shadow roots and parts of native controls.
- A second process is refused a session while the holder has it.
- A broker restart and an update leave Firefox running and Agents able to continue.
- README, INSTALL.md, PRD and Technical specification say what was built and its limits.

## Out of scope

The everyday Firefox profile, Safari, macOS and Windows in the first release, hiding automation from sites, raw protocol commands, tracing, the JavaScript debugger, video recording, and signing the extension with Mozilla.

## Terms

To add to `GLOSSARY.md` when this is built:

- **browser-pact profile:** the Firefox profile that only browser-pact opens for Agents.
- **Session holder:** the process that starts Firefox and holds the only remote-control session.
