# 10: Overview opening rules and toolbar icon

**What to build:** The toolbar icon (no popup) and `Alt+Shift+S` open the Overview: focus an open one outside Spaces; else open in the last focused normal non-Space window; else a new window. Never inside a Space window. Works while page input is gated. Add `open-overview` to the manifest commands if missing.

**Blocked by:** 09

**Status:** resolved

- [x] Existing Overview outside Spaces is focused, not duplicated
- [x] Never opens in a Space window
- [x] New window when every window is a Space
- [x] Works while the Shield is up
- [x] Opening rules covered in `overview`

The earlier Dock unit case still expects a toolbar click to Take over and open `panel.html`. The Overview e2e verifies that the toolbar opens `overview.html` while the Agent keeps control.
