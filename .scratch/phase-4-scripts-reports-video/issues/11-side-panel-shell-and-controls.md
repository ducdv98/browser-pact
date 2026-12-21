# 11: Side panel shell and Controls tab

**What to build:** The real side panel opens beside a Space tab from the Dock button, the Overview card menu and `Alt+Shift+R` (nothing outside a Space), replacing the placeholder. It shows the active tab only if it is in a Space, acts only on trusted clicks, stores nothing, and its Controls tab offers Take over, Pause, Stop and Give back through the existing control path.

**Blocked by:** 01

**Status:** resolved

- [ ] Panel opens from all three entry points and shows nothing for a non-Space tab
- [ ] Controls change control state through the service worker
- [ ] Untrusted clicks do nothing
- [ ] Nothing in the panel appears in recordings
