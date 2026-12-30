# Firefox development build

The Firefox development build runs on Linux with Firefox 162 or later. An Agent can create, list, rename, switch to and close Spaces. It can list, open, select, adopt and close tabs in those Spaces and navigate or reload a managed tab. It can take a Snapshot of a managed tab and list its frames, and click, type, press keys, hover, scroll and select in it. A tab opened by the Person stays protected from Agent closure after adoption. Navigation can return at commit or load, start without waiting, or wait for a visible CSS selector. A reload can bypass the cache. The Person's controls work as described below, with `space_claim`, `space_release`, `space_handoff`, `space_resume`, `space_wait_for_control`, `space_status` and `space_mark_error`.

The MCP server selects Firefox when the state folder's `settings.json` contains `"browser": "firefox"`. The first supported tool starts the Session holder and the browser-pact profile. Set `BROWSER_PACT_FIREFOX` or `firefoxPath` in `settings.json` to choose the executable. The environment variable takes precedence. A matching native host must be registered for the Firefox extension, which the installer does (below). The development build is in `dist/extension-firefox`.

It can list and read a tab's requests and console messages, mock and block requests, and emulate a part of what Chrome emulates. It can drag with the pointer, give files to a page, answer JavaScript dialogs and save downloads.

It takes screenshots, and it has the Overview with its previews and actions, the side panel and the Give-back note.

It runs `browser_evaluate`, `browser_wait` and `browser_run`, and makes Repro reports with `browser_report`.

Five tools are not available in Firefox: `browser_cdp`, `browser_events`, `browser_trace`, `browser_debug` and `browser_record`. They stay listed and answer `UNSUPPORTED`, and `browser_capabilities` names them. The other 36 tools work, within the limits below; `browser_navigate` can return a Snapshot as in Chrome. A tab whose context Firefox cannot identify fails with a tool error. Local files and protected browser pages are unavailable to navigation. A hostile process running as the same user can access the Session holder's secret through Firefox's environment. See the [Session holder decision](adr/0003-firefox-session-holder.md) and the [tab command decision](adr/0004-firefox-tab-commands.md).

## Control

A Space page has the Dock and, while the Agent has control or is paused, the Shield, in every frame. Take over and Stop cancel the Agent's commands and refuse new ones. Pause holds them until Resume. Only the Person ends a Take over, by Give back. The toolbar button opens the Overview, and its badge shows what Chrome's shows. The Dock names the side panel's shortcut where Chrome's Dock has a button.

The shortcuts are not all Chrome's: `Alt+Shift+K` takes over or gives back, `Alt+Shift+O` opens the Overview, and `Ctrl+Alt+Y` opens the side panel of a Space. On Linux, Firefox takes `Alt+Shift` with a menu bar letter for the menu, so Chrome's `Alt+Shift+E` would open Edit.

Firefox has no way to drop all input to a page, so the Shield alone keeps the Person's input out. It takes the Person's clicks (all mouse buttons), keys, wheel with and without `Ctrl`, scrollbar drags, selection and drags in the page and its frames, and the page's access keys. Text composed with a dead key or `Ctrl+Shift+U` cannot be cancelled. It is ended at its start by taking the focus from the field for a moment, and the page gets none of its composition or input events. A key of the Agent that arrives in that moment is sent again. So is a key that Firefox never gave the page while the Person composed. In a test with every core kept busy, the page now and then still heard no `input` event for a character that the field did get. The page can still see that something happened: `blur` and `focus`, `change` where the field's text had changed, and on a text field or text area a change of its `style` attribute, because the field is hidden and shown again. It does not cover:

- The browser's own controls: the tabs, the toolbar, the address bar, the menu bar and Firefox's shortcuts that a page cannot cancel. The Person can navigate, reload or close the Space with them.
- `Shift` with a right click, which opens Firefox's own menu in spite of the page.
- Pages where Firefox runs no extension scripts, such as `addons.mozilla.org`, the PDF viewer and reader view.
- The moment between a new document and the arrival of the Space's state.

The Overview can open in a window that does not come to the front (seen under Openbox).

The extension takes no Agent request until the Shield is on the pages that are open. A tab that does not answer, such as one showing a dialog, can delay that.

Tried only with X11 input under Xvfb with Openbox. Not tried: Wayland, a touchscreen, real hardware, an input method such as IBus. The back and forward buttons were tried as X buttons 8 and 9.

If the Broker goes away, the Spaces go back to the Person and the Shield comes down. If the Session holder goes away, so does the Shield, every Space asks the Person to close and restart Firefox, no Space can be given back, and Agent requests are refused. If the extension is removed or reloaded, the Shield and Dock it left stop showing and blocking at once.

## Install, sign-in and doctor

`npm run install:host -- --browser firefox` writes the native host manifest in `~/.mozilla/native-messaging-hosts`, makes the browser-pact profile (`<state folder>/firefox-profile`), sets `"browser": "firefox"` in `settings.json` and, when `BROWSER_PACT_FIREFOX` is set, keeps that path as `firefoxPath`. [INSTALL.md](../INSTALL.md#installing-for-firefox) has the steps. Running it again restores a missing `extension-firefox`. With `--dev` it uses the checkout and its `dist/extension-firefox`, so build first.

It refuses, before writing anything:

- a state folder that holds an installation for Chrome, Brave, Edge or Chromium, since one installation serves one browser. The Chrome installer refuses a folder with a Firefox installation likewise, which the Firefox installer marks with `.firefox-installation`;
- a native host manifest of its name that this installation did not write, such as one of another state folder;
- a `firefox-profile` that is not a folder, such as a link to another profile;
- a `BROWSER_PACT_FIREFOX` that is not a program;
- a `.mcp.json` that is a link leading nowhere.

With another `--home`, the two live side by side. In one checkout, install Chrome first: Firefox then takes the name `browser-pact-firefox` in `.mcp.json`. The Chrome installer refuses to replace the `browser-pact` entry of a Firefox installation; with `--no-mcp-config` it installs, and you register it under another name.

`--uninstall --browser firefox` removes only what browser-pact can be shown to have written, so other files in the state folder stay, and keeps the profile, with its sign-ins. It refuses while a Firefox has that profile open. An uninstall that names no browser, or a Chromium one, refuses a Firefox installation.

`npm run firefox:sign-in` opens the profile without remote control, on an address if one is given. While that window is open, a tool that needs Firefox fails and says to ask the Person to close it. A sign-in that the site keeps only until the browser closes is lost with the window, and a window that is ended with a signal right after signing in can lose the newest cookies.

`npm run doctor -- --browser firefox` (the default in a state folder installed for Firefox) checks the platform, display, Node, Firefox and its version, the token, native host, extension files, setting, profile and Session holder. It does not start Firefox, so it checks that the extension is connected only while Firefox runs. A native host manifest that belongs to another state folder fails.

A Snap package of Firefox is reported by the installer and the doctor: Snap keeps it out of hidden folders, where the profile is. This was not tried with a Snap or a Flatpak.

## Restarts, recovery and updates

A Broker restart, an extension reload and an update leave Firefox and the Session holder running. The new Broker connects to the same holder. As after any lost connection, a Space is then with the Person until its Agent claims it.

Saved Spaces follow Chrome's rules. After a Firefox restart, a Space that an Agent held when it was last saved, driving it or having handed it to the Person, opens again when that Agent, still running, next uses Firefox, and only that Agent can claim it. No Agent reclaims a Space that the Person had taken over, paused or stopped. The Person can restore or forget any Saved Space in the Overview, and assign it once it is restored. A quit closes the windows one by one and tells the extension of each, so after a window closes the extension waits 2 seconds before it saves. If Firefox exits within them, the Space of that window is still saved, also when the Person had closed it. After an extension reload, an update included, a Space keeps its window and tabs. They are kept in the extension's IndexedDB in the browser-pact profile, which pages and content scripts cannot read. A window mark (`sessions.setWindowValue`) tells a reload from a restart. Restored tabs load their saved address again: form input, scroll position and history are not kept. A page that had not finished its first load when Firefox closed can come back blank.

With the Session holder gone, no tool starts another Firefox while the old one still has the browser-pact profile open: the tool fails and says to close and restart Firefox. This also applies to a window that the Person opened with that profile.

A release holds the Firefox extension (`extension-firefox/`) and the Session holder (`firefox/session-holder.mjs`). The installer and the updater keep the extension in `<state folder>/extension-firefox`, which the holder installs from, so an update reloads the new version. The updater of a release from before Firefox support does not make that folder. The holder then starts no Firefox and says to run the installer again, as it does for a folder that browser-pact did not make. The holder itself changes only when Firefox is next started.

Requests of a frame that goes away, such as one still loading when its page navigates, are listed as `failed: NS_BINDING_ABORTED`. Firefox reports no end for them itself.

## Snapshot

`browser_snapshot` and `browser_frames` work in Firefox, with `scope`, `root`, `maxLines` and refs as in Chrome. A ref stays the same until the tab shows a new document. The page is read by browser-pact's own script, run in a separate script sandbox in each frame, so globals that page code has replaced do not change what is reported. The script also computes roles and names. It covers the common parts of accessible-name computation, not all of it.

While the Agent is paused, a read is held until Resume, and a page read before the pause is read again after it.

Not reported:

- Content in closed shadow roots.
- The parts inside native controls, such as the fields and buttons of a date or time input, and video controls.
- Text masked with `-webkit-text-security`, as a value, in a name or as text. Chrome shows dots where Firefox leaves it out.

A frame whose content could not be read is counted in a note at the end of the Snapshot. A page whose content is over 4 MiB after compression cannot be read at all: `root`, `scope` and `maxLines` are applied after the page is read, so they do not help. The error says to navigate to a narrower view of the page.

Where the Snapshot differs from Chrome's, measured with Firefox 162.0.2 and Chromium 161 on the demo app, the demo shop, the test site, a page of hard cases and nine public pages:

- A date or time input is one `textbox`, often without a name.
- An element with no name of its own that only a `title` inside it describes takes that title, such as the "upvote" arrows of Hacker News. Chrome leaves them unnamed.
- A space between parts of a name can be missing or added, such as before a link that only has an `aria-label`, or after a line break.
- An editable element with a label is a `textbox` with a ref. Chrome reports it as `generic` without one.
- Some nesting and wrapper lines differ, such as `rowgroup` around rows without an explicit table body, a select's option list, list markers and the text of a wrapping label.
- Content in a block with `content-visibility: auto` that is off screen is reported. Chromium leaves it out of its accessibility tree, which on react.dev is 89 elements of the example apps.

A very large page takes a few seconds: about 4 s for a long reference page with 8,000 lines.

## Input

`browser_click`, `browser_type`, `browser_press`, `browser_hover`, `browser_scroll` and `browser_select` work, with targets and receipts as in Chrome, except as listed here. The input is Firefox's own BiDi input, so the page sees it as real. `browser_select` sets the option by script, as in Chrome.

One command is one step under one permit of the Shield: a whole click, with its move and its double or triple presses, one move, one turn of the wheel, or one key with its modifiers. Take over, Stop and Pause take effect between two steps. During an action the Shield stays up with a small hole at the Agent's pointer, and the Person's input is kept out of the page as at other times. A permit that a busy page has not answered is asked for again until the deadline of the input.

A click without a press at the target, or a left click whose press got no click event, is `INPUT_INTERRUPTED`. Input that no document of the tab saw, such as under an HTTP sign-in prompt, is `INPUT_BLOCKED`.

The keys of browser-pact's shortcuts go to the page when the Agent presses them, and Firefox's own shortcuts such as `Control+W` are not run by the Agent's keys.

Where it differs from Chrome:

- Text is typed key by key, one step for each character, also without `slowly`, so a long text takes longer.
- A line break in typed text is `Shift+Enter`. In a single-line `input` it is left out.
- Text with a tab character is refused. Press `Tab` with `browser_press` to move the focus.
- Receipts list network requests and wait for them as in Chrome, from the Agent's first command on the tab.
- Text and keys with a private use character (U+E000 to U+F8FF) are refused, because Firefox takes these for special keys.
- The tools' own scripts run with the page's origin. A timer or a request that one has started can still run after Take over or Stop.
- Recordings are unavailable.

## Screenshots

`browser_screenshot` works with the same options as in Chrome: `png`, `jpeg` and `webp`, `quality`, `fullPage`, `target`, `hiDpi`, `includeOverlay` and `path`. The overlay is out of the image unless asked for; the page is as it is, its own fixed elements and popovers included. The Shield keeps blocking while the overlay is out of sight. A tab behind another tab or window is captured too.

The image is taken by the extension, with `tabs.captureTab`, only for a managed tab of the Agent's Space and only while the Agent has control. Take over cancels a capture under way, and an image taken before a Pause is taken again after Resume. A tab with a JavaScript dialog cannot be captured. A large image passes from the Broker to the MCP server in several pieces.

- Firefox captures no WebP, so a `webp` image is encoded from a PNG.
- Image pixels are CSS pixels, or with `hiDpi` the page's device pixels. The page zoom is not applied.
- An image of more than 48 MiB as base64 text fails with `UNSUPPORTED`, and a page too tall or wide for Firefox's canvas fails with `INTERNAL`.

## Overview, side panel and Give-back note

The Overview works as in Chrome, with previews, Take over, Pause, Resume, Stop, Hand back, Assign, Rename, New Space and closing. A preview is never taken of a Space that the Person has taken over. It lacks:

- **Notify me** and the notification for a Hand-off. The switch is not shown.
- Opening the side panel. Firefox opens a sidebar only for its own button or a shortcut, so the card's menu item opens the Space and names the shortcut.

The side panel is Firefox's sidebar. `Ctrl+Alt+Y` opens it on a Space page, also while the Agent drives, and Firefox's sidebar button opens it anywhere. The Dock cannot open it. Its shortcut is no `Alt+Shift` key: Firefox acts on a page's access key on such a key before any command, which would move the focus under an Agent that types and leave the sidebar shut. So if the Person changes it to an `Alt+Shift` key, the overlay cancels it as any other key and it opens nothing on a Space page; Firefox's sidebar button still does. The keyboard stays on the page when it opens, so click in the panel to type there. It has only the Controls: the Repro, Network and Console views of Chrome's panel are not in Firefox.

The Give-back note and element pointers work as in Chrome. What the Person types in the panel reaches no page, and the draft is kept where no content script reads it. For a pointer the Broker, not the page, finds what is at the point, in the `browser-pact` sandbox of the frame. Frames of other origins can be pointed into. The limits:

- An element inside a closed shadow root cannot be pointed at; the pointer names the element that holds the root.
- A pointer's ref is stale once its frame shows another document.

## Scripts

The Agent's code for `browser_evaluate` and for the `function` of `browser_wait` runs in a script sandbox of each frame, apart from the one that browser-pact's own scripts use. Results, errors and timeouts are reported as in Chrome, and the checks of `browser_wait` and the output masking are the same code. The script of `browser_run` runs in the MCP process as in Chrome, and each of its steps is a tool call that the extension approves.

Differences from Chrome:

- The page's own globals are not visible by their names. Read them through `window.wrappedJSObject`.
- Do not count on a declaration of one call being there in the next.
- With top-level `await` in statements, the value is that of the last statement, if it is an expression that follows a `;`, or one that starts a line and does not begin with `(`, `[`, a backquote, `+`, `-` or `/`.

Take over and Stop end the Agent's calls and stop what its scripts left running in the sandbox, in every frame where one ran. The loss of the Broker does so too. Stopped are timers (`setTimeout`, `setInterval`), `requestAnimationFrame`, `requestIdleCallback`, `scheduler.postTask` and `scheduler.yield`, listeners added with `addEventListener`, mutation, intersection, resize and performance observers, `fetch`, `XMLHttpRequest`, `WebSocket` and `EventSource`, and the reading of a reply's body by its methods, its reader, `pipeTo` or `for await`. Code that waits for one of these goes no further. They work again after Give back, but what was stopped stays stopped.

This works by replacing those functions in the sandbox, so it is not complete. Firefox has no way to end a script, and these go on while the Person has control:

- Code that is running and does not yield, until it returns.
- Handlers set as properties, such as `element.onclick = ...`, and code that waits for one of them, or for any other promise of the platform that is not listed above.
- Work handed to the page itself through `window.wrappedJSObject`, such as its timers.
- What was made through another window, such as an `iframe.contentWindow`, and workers and message channels.
- Code that waits for a platform function which was handed a reply or its body and reads it itself, such as `WebAssembly.instantiateStreaming`. That function fails when the request is ended, and the code goes on with the failure.
- A request that has already reached the server, and requests made in other ways, such as `navigator.sendBeacon` or a form.

`tests/firefox/script-stop.e2e.ts` tests what stops. Of what goes on it tests three cases: a property handler, code that waits for one, and a timer of the page.

## Repro reports

`browser_report` is the same code as in Chrome, with the same masking. A report holds what was captured while the Agent had control: the Broker drops what the page logs and requests during the Person's time, and no screenshot is taken then. It is frozen if Firefox or the Broker is lost. The environment names Firefox and its major version. Firefox's side panel has no view of the report, so the Person cannot copy or save it from there.

## Drag, upload, dialogs and downloads

`browser_drag`, `browser_upload`, `browser_dialog` and `browser_downloads` work on tabs of the Agent's Space. Paths follow the same host file rules as in Chrome.

Drag:

- A drag is made with the pointer: press, moves, release. While the button is down, the moves and the release go to the document that got the press.
- **HTML5 drag-and-drop does not work.** Firefox starts a native drag for WebDriver BiDi's pointer actions, and ends it at the release without sending the page `drop` or `dragend`. This was tried with one command and with several, with pauses and repeated moves, on Xvfb with and without a window manager. A source that the page marks `draggable="true"` is refused with `UNSUPPORTED` before anything is done. A drag that turns out to be native only once the pointer moves, such as of a picture, a link or selected text, ends with `UNSUPPORTED` and nothing is dropped; the page has had the press and `dragstart`.
- A drag from one frame to another is refused.
- The Person cannot drop on a page that the Agent controls with a native drag from another program: the overlay answers that nothing is taken there. If the Person holds a drag over the page while the Agent drags, the Agent's drag can fail with `INPUT_INTERRUPTED`.
- A Pause during a drag lets the button go and fails the drag.

Upload:

- A file input gets its files directly. For a button that opens a file chooser, the click is made with the chooser caught in the page, so no window opens. The catch is taken out when the upload ends and at Take over or Stop. If the Broker is lost in the middle, the page can keep its chooser shut for up to 10 minutes or until it is loaded again. When a dialog comes before the chooser, the upload reports it; answer it and upload again.
- A chooser of an input inside a closed shadow root cannot be caught. The page gets the files, the Firefox window stays open, and the reply asks to have the Person close it.

Dialogs:

- `alert`, `confirm`, `prompt` and leave-page warnings stay open until answered, by the Agent with `browser_dialog` or by the Person. Firefox answers none of them by itself, also none of the Person's.
- While a dialog is open, its page takes no input. An action that opens one ends there and reports it. A drag lets its button go when the dialog closes, and the page may get no `mouseup` for it.
- `browser_dialog` cannot reach every dialog: not one of a tab whose page the Agent has not yet worked on, such as a popup that shows an `alert` as it loads, and not one that was open when the extension restarted. Such a call fails; the Person can answer the dialog. After a restart of the Broker or a Give back the dialog can be answered, although `browser_snapshot` and receipts may not name it.
- A leave-page warning holds `browser_navigate`, whose reply names the dialog with `loaded: false`.

Downloads:

- A download belongs to the Space whose tab started it while the Agent drove the tab. A popup of such a tab counts until it has loaded a page, so that a download it was opened for is not lost; after that only if the Agent works in it. Firefox saves it in the `Downloads` folder of its home.
- The list is kept in memory. It is empty after a restart of the extension, and a download that is running when the Broker restarts stays `in_progress`.

## Network, console, interception and emulation

`browser_network`, `browser_console`, `browser_intercept` and `browser_emulate` work on tabs of the Agent's Space, with credentials masked as in Chrome. Take over, Stop, hand-off and release lift interception and emulation and end the collecting; Give back and resume put the rules and the emulation back. Nothing of the Person's time is collected, and only what happens after the Agent's first command on a tab, or its first after control returns, is listed. If the rules or emulation cannot be put back, the tools that act on the page fail until they can. A lost Broker lifts them too. If the Session holder is lost, they cannot be lifted: paused requests and emulation last until Firefox restarts, and a tab that had interception rules can load nothing more. The Dock says to restart Firefox.

Firefox cannot emulate touch or a mobile viewport. The [Technical specification](Technical%20specification.md#network-console-interception-and-emulation-in-firefox) lists what emulation does and the other limits.

## Run the Firefox suite

With Xvfb, Openbox, `/usr/bin/python3` with the X11 and XTest libraries and a systemd user manager available, set `BROWSER_PACT_FIREFOX` to the executable and run the Linux suite.

```sh
BROWSER_PACT_FIREFOX=/path/to/firefox npm run test:firefox
```

The suite builds the extension, starts Firefox with temporary home and state directories, and runs the extension install and Broker restart smoke tests and the Agent tool tests. The Linux CI job installs Firefox 162.0.2 and runs the same command. For the focus check in a headless Mutter session, set `FIREFOX_E2E_DISPLAY=wayland` and pass `-- --test-name-pattern 'Firefox window focus'`. This check also needs Mutter, a D-Bus session launcher and Python's GI bindings.

## Window focus

In headless Mutter 46.2 on Wayland, Firefox 162.0.2 gave the new Space focus with the focus guard enabled and disabled. With the guard enabled, the Broker set `focus-new-windows` to `strict` during creation and restored `smart` afterward. On Openbox with Xvfb, the Person's Firefox window also lost focus and the new Space took it. A new Space taking focus is accepted.
