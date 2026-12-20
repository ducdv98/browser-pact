# 10: Overview opening rules and toolbar icon

**What to build:** The toolbar icon (no popup) and `Alt+Shift+S` open the Overview: focus an open one outside Spaces; else open in the last focused normal non-Space window; else a new window. Never inside a Space window. Works while page input is gated. Add `open-overview` to the manifest commands if missing.

**Blocked by:** 09

**Status:** ready-for-agent

- [ ] Existing Overview outside Spaces is focused, not duplicated
- [ ] Never opens in a Space window
- [ ] New window when every window is a Space
- [ ] Works while the Shield is up
- [ ] Opening rules covered in `overview`
