# Firefox development build

The Firefox development build runs on Linux with Firefox 162 or later. An Agent can create, list, rename, switch to and close Spaces. It can list, open, select, adopt and close tabs in those Spaces and navigate or reload a managed tab. It can take a Snapshot of a managed tab and list its frames. A tab opened by the Person stays protected from Agent closure after adoption. Navigation can return at commit or load, start without waiting, or wait for a visible CSS selector. A reload can bypass the cache.

The MCP server selects Firefox when the state folder's `settings.json` contains `"browser": "firefox"`. The first supported tool starts the Session holder and the browser-pact profile. Set `BROWSER_PACT_FIREFOX` or `firefoxPath` in `settings.json` to choose the executable. The environment variable takes precedence. A matching native host must be registered for the Firefox extension. The development build is in `dist/extension-firefox`.

Other tools, navigation snapshots, the Person's Space controls, the Shield, captures and Saved Space recovery are unavailable in this build. A tab whose context Firefox cannot identify fails with a tool error. Local files and protected browser pages are unavailable to navigation. A hostile process running as the same user can access the Session holder's secret through Firefox's environment. See the [Session holder decision](adr/0003-firefox-session-holder.md) and the [tab command decision](adr/0004-firefox-tab-commands.md).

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

## Run the Firefox suite

With Xvfb, Openbox and a systemd user manager available, set `BROWSER_PACT_FIREFOX` to the executable and run the Linux suite.

```sh
BROWSER_PACT_FIREFOX=/path/to/firefox npm run test:firefox
```

The suite builds the extension, starts Firefox with temporary home and state directories, and runs the extension install and Broker restart smoke tests and the Agent tool tests. The Linux CI job installs Firefox 162.0.2 and runs the same command. For the focus check in a headless Mutter session, set `FIREFOX_E2E_DISPLAY=wayland` and pass `-- --test-name-pattern 'Firefox window focus'`. This check also needs Mutter, a D-Bus session launcher and Python's GI bindings.

## Window focus

In headless Mutter 46.2 on Wayland, Firefox 162.0.2 gave the new Space focus with the focus guard enabled and disabled. With the guard enabled, the Broker set `focus-new-windows` to `strict` during creation and restored `smart` afterward. On Openbox with Xvfb, the Person's Firefox window also lost focus and the new Space took it. A new Space taking focus is accepted.
