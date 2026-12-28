# Firefox support: decisions and research

Dated 2026-12-28. Not a spec. Firefox comes before Windows support (changed the same day; it was to follow Windows and approval before risky steps).
The README and PRD still say Firefox is unsupported, and stay that way until a release supports it.

## Decisions

1. **Goal:** a Person who uses Firefox has an Agent work in a signed-in Firefox. Cross-browser testing is not the goal.
2. **Scope:** Firefox only. Safari stays out.
3. **Guarantee:** Take over and Stop are enforced as in Chrome, and the Person's daily profile never gets an unauthenticated remote-control port.
4. **Blocked input:** the Person's clicks and keys must be blocked while the Agent drives, or Firefox is not released. If a prototype shows it cannot be done, decide again.
5. **Route (the prototype supports it):** a separate Firefox profile for browser-pact, whose WebDriver BiDi session browser-pact holds from browser start to exit. The Person signs in again in that profile. This gives up part of decision 1: the Agent does not work in the everyday profile.
6. **Timing:** Firefox comes before Windows support. It starts with a prototype.

Set aside: extension only (everyday profile, but untrusted input and missing tools); waiting for Mozilla to give extensions a debugger API (no date).

## Prototype results (2026-12-28)

Firefox 162.0.2, Linux arm64, Xvfb without a window manager; real X11 input (XTEST) as the Person, BiDi input as the Agent. One run of each final probe. Code on branch `prototype/firefox-gate`.

**Blocked input: passes.** A page-level Shield (capture listeners plus a top-layer blocker) kept out clicks, keys, wheel (also on a busy page), scrollbar and slider drags, selection, hover, middle and right click, Tab, and input into same-origin and cross-origin iframes. While the Agent worked and the Person sent 1,450 actions, all 300 Agent keys arrived and no Person action reached the page.

Two things the Shield must do: have the blocker, and never `preventDefault` the Person's `pointerdown`.

**Agent mouse clicks can be lost** to the Person's mouse, because both share one pointer. Out of 100: 100 with the mouse still, moving, holding or dragging; 97 at 5 clicks a second; 65 at full speed. A lost click shows as `mousedown` without `click`, so it can be reported. A BiDi `touch` pointer got 100 of 100 in every case, but pages can tell it is touch. `pen` is not implemented. No property of an event reliably told X11 input from BiDi input (only `timeStamp`, and `mozPressure` on `mousedown`).

**Single session: passes.** While the owner held the session, and after its socket dropped, every other connection was refused a session and could not drive or close the browser. The owner could not reconnect with its session id either. So a lost connection means restarting Firefox: a design problem for broker restarts and updates, and a reason to have a small long-lived process hold the session.

**Not tested:** a desktop with a window manager, Wayland, macOS, real hardware input and touchscreens; the Shield as an extension content script; `document.open`, the PDF viewer and error pages; browser shortcuts and the browser's own context menu (Shift+right-click).

## Snapshot prototype (2026-12-28)

A walker over the DOM of each frame, rendered by `mcp/snapshot.ts`, against the same renderer fed by Chromium's accessibility tree. One round of tuning, one final run, no line limit. Code on branch `prototype/firefox-snapshot`.

**Verdict: good enough to build on.** Counted by role, over elements that carry a ref:

| Pages | Elements in Chromium | Absent in Firefox | Extra in Firefox | Present but named differently |
| --- | --- | --- | --- | --- |
| 17 local (demo app, demo shop, test site, one page of hard cases) | 203 | 2 | 2 | 13 |
| 9 public | 7,422 | 21 | 108 | 2,240 (1,982 on one MDN page) |

- **Names are the main gap.** Table rows that Chromium leaves unnamed get long names; text that only names an inner element (`Full support` in MDN's compatibility table) is lost. An accessible-name implementation that follows the W3C algorithm is real work.
- **Out of reach for page scripts:** closed shadow roots, and the parts inside native controls such as date fields.
- **Extra elements:** 89 of the 108 are on react.dev; not explained (perhaps an example that had not loaded in Chromium).
- **Speed:** under 0.3 s on most pages, 1.4 s on a long Wikipedia article, 3.7 s on MDN.
- A role and name match does not show that states, values and nesting match. Some nesting differs (`rowgroup`, inline `code` and `strong`).
- Not tried: Firefox's own accessibility service, reachable only with `MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1`, which lets the session run browser-privileged code.

## Extension install check (2026-12-28)

On release Firefox 162.0.2, `webExtension.install` over BiDi loaded an unsigned MV3 extension from a folder for that run. Its content script ran and `sendNativeMessage` reached a native host. So no Mozilla signature or manual load step is needed while browser-pact holds the session. `navigator.webdriver` was `true`. One run, probe not kept.

## Ticket checks (2026-12-28)

Each is on a local branch with a `probes/FINDINGS.md`; never merge them.

### Shield and permits as an extension (`prototype/firefox-extension-shield`)

The Person's input was kept out and all Agent keys landed (300/300) with permits over socket → native host → extension → content script. About 5 ms added per input step on a quiet machine (11 ms median with other work running). Input dropped under an HTTP sign-in prompt is detectable.

Clicks, out of 100: one step 100 at rest, 99-100 at 5 clicks a second, 85-87 hammering; three steps 100, 89-92, 0. So a click is sent as one step.

### Extension APIs (`prototype/firefox-window-apis`)

| Need | Firefox |
| --- | --- |
| A Space window that does not take focus | **Missing**, by extension and by BiDi. Chromium kept the Person's window active in the same setup. |
| Side panel | Opens only from the toolbar button or a shortcut |
| Previews and captures of a background window | Work (PNG, JPEG; no WebP) |
| Tab groups | Work |
| Background page | Unloads after 30 s without a native port; stays with one |
| Checkpoints closed to content scripts | **Missing** (`storage.local.setAccessLevel`) |

### Accessible names (`prototype/firefox-accname`)

`dom-accessibility-api` found no more elements, renamed 188 more, lost 215 more words and doubled the script. Not to be used as it is.

## Research

Checked by a Codex research run against mostly primary sources. Nothing was tried in a real Firefox. Recheck before relying on it: BiDi changes with each release.

- No extension API like `chrome.debugger`: [original request closed WONTFIX](https://bugzilla.mozilla.org/show_bug.cgi?id=1241448); [BiDi-backed proposal](https://bugzilla.mozilla.org/show_bug.cgi?id=1840132) open and unscheduled.
- CDP was removed in Firefox 141 ([prefs](https://source.firefox.dev/docs/remote/Prefs.html)). WebDriver BiDi offers trusted input, file input, network events and interception, response bodies (collector registered in advance, size-limited), emulation, downloads, screenshots, screencast (154+), dialogs and preload scripts ([spec](https://www.w3.org/TR/2026/WD-webdriver-bidi-20261221/), [MDN](https://developer.mozilla.org/en-US/docs/Web/WebDriver/Reference/BiDi/Modules/input)).
- Stable Firefox needs `--remote-debugging-port` at launch. Loopback only, Host and Origin checks, no authentication. `navigator.webdriver` is true and the address bar shows a robot icon ([security](https://source.firefox.dev/docs/remote/Security.html)).
- Nightly has a runtime opt-in (`remote.experimental.dynamicstart.enabled`) limited to a [dedicated container](https://bugzilla.mozilla.org/show_bug.cgi?id=2096809), so it does not see the Person's signed-in sites.
- Extensions: MV3 with event pages (no service worker, no offscreen documents), `sidebar_action` instead of `sidePanel`, native messaging, `tabGroups` (139+), `tabs.captureTab`. Release Firefox requires Mozilla signing, also for [self-distribution](https://extensionworkshop.com/documentation/publish/self-distribution/).
- Safari: automation runs in separate marked windows without the signed-in sessions; no `tabGroups` or sidebar API; an extension needs a macOS app.

Unverified third-party reports: Firefox [allows one BiDi session at a time](https://github.com/aresstack/playwright4j/pull/56), and Mozilla [plans to allow several](https://github.com/trycua/cua/issues/2286) (bug 1862018), which would weaken decision 5.
