# 12: Drag, upload, dialogs and downloads

Status: ready-for-human
Category: enhancement
Blocked by: 11
Spec: [../spec.md](../spec.md)

## What to build

`browser_drag` (pointer and native HTML5), `browser_upload`, `browser_dialog`, `browser_downloads`, with the same host file rules as today.

## Acceptance

- Their tests, including the file rules, pass against Firefox.
- A native drag of the Person cannot drop on the page while the Agent drags. If Firefox cannot do this, report it to the owner.

## Comments

2026-12-29: Built, reviewed and merged, except native HTML5 drag, which needs the owner. Typecheck, build, 340 unit tests, 84 Firefox tests and all 53 Chrome e2e files pass locally, on X11. Not run in CI. The review fixes were not reviewed a second time.

**Owner: accept or not.** Firefox 162 starts a native drag from WebDriver BiDi pointer actions but ends it at the release without `drop` or `dragend`. Tried: one command and several, pauses, repeated moves, Xvfb with and without a window manager. A `draggable="true"` source is refused before anything is done, and a picture drag after the press, with nothing dropped. Pointer drags work. The Person's native drag cannot drop on the page.

- Fixes what `main` did before: Firefox closed the Person's alerts and accepted their leave-page warnings.
- Limits: no drag from one frame to another; a file input in a closed shadow root leaves Firefox's chooser window open; a popup that alerts as it loads, and a dialog left open across an extension restart, cannot be answered; after a dialog cuts a drag short the page may get no `mouseup`; the download list is lost when the extension restarts.
- Not tested: a test for the upload behind a `confirm()` was never seen failing.
