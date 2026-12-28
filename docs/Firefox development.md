# Firefox development build

The Firefox development build runs on Linux with Firefox 162 or later. An Agent can create, list, rename, switch to and close Spaces. It can list, open, select, adopt and close tabs in those Spaces and navigate or reload a managed tab. A tab opened by the Person stays protected from Agent closure after adoption. Navigation can return at commit or load, start without waiting, or wait for a visible CSS selector. A reload can bypass the cache.

The MCP server selects Firefox when the state folder's `settings.json` contains `"browser": "firefox"`. The first supported tool starts the Session holder and the browser-pact profile. Set `BROWSER_PACT_FIREFOX` or `firefoxPath` in `settings.json` to choose the executable. The environment variable takes precedence. A matching native host must be registered for the Firefox extension. The development build is in `dist/extension-firefox`.

Other tools, navigation snapshots, the Person's Space controls, the Shield, captures and Saved Space recovery are unavailable in this build. A tab whose context Firefox cannot identify fails with a tool error. Local files and protected browser pages are unavailable to navigation. A hostile process running as the same user can access the Session holder's secret through Firefox's environment. See the [Session holder decision](adr/0003-firefox-session-holder.md) and the [tab command decision](adr/0004-firefox-tab-commands.md).

## Run the Firefox suite

With Xvfb, Openbox and a systemd user manager available, set `BROWSER_PACT_FIREFOX` to the executable and run the Linux suite.

```sh
BROWSER_PACT_FIREFOX=/path/to/firefox npm run test:firefox
```

The suite builds the extension, starts Firefox with temporary home and state directories, and runs the extension install and Broker restart smoke tests and the Agent tool tests. The Linux CI job installs Firefox 162.0.2 and runs the same command. For the focus check in a headless Mutter session, set `FIREFOX_E2E_DISPLAY=wayland` and pass `-- --test-name-pattern 'Firefox window focus'`. This check also needs Mutter, a D-Bus session launcher and Python's GI bindings.

## Window focus

In headless Mutter 46.2 on Wayland, Firefox 162.0.2 gave the new Space focus with the focus guard enabled and disabled. With the guard enabled, the Broker set `focus-new-windows` to `strict` during creation and restored `smart` afterward. On Openbox with Xvfb, the Person's Firefox window also lost focus and the new Space took it. A new Space taking focus is accepted.
