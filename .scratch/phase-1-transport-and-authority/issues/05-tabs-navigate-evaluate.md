# 05: Tabs, navigate and evaluate

**What to build:** An Agent can open, list, close, select and adopt tabs in its Space, navigate and reload, and evaluate JavaScript, through debugger sessions the service worker owns. It can never close or touch tabs it does not manage.

Parent spec: `.scratch/phase-1-transport-and-authority/spec.md`.

**Blocked by:** 04

**Status:** done

- [x] `browser_tabs`, `browser_navigate` and `browser_evaluate` work end to end, with the specified required-argument errors
- [ ] `TAB_PROTECTED`, `TAB_NOT_IN_SPACE`, `TAB_NOT_MANAGED`, `TAB_NOT_FOUND`, `TAB_CLOSED` and `DEBUGGER_DETACHED` (under 3 s) behave as specified
- [x] Popups from managed tabs join the Space; Person-opened tabs stay unmanaged until adopted
- [x] `PROTECTED_PAGE` for `chrome://` pages, never a fake success
