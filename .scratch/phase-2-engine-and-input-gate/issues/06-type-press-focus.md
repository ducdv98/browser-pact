# 06: browser_type, browser_press and focus checks

**What to build:** Typing with `clear`, `submit` and `slowly`, key chords in Playwright syntax with `repeat` and `ControlOrMeta`, a shared focus module used by both engine and burst, `receivedBy`, `ELEMENT_NOT_ACTIONABLE` when focus moved before typing and `INPUT_INTERRUPTED` after clearing. Proves the central promise: a 120-event typing burst against 10,000+ trusted human clicks lands zero human clicks and all 60 keystrokes.

**Blocked by:** 04

**Status:** ready-for-agent

- [ ] `acceptance` e2e passes including the burst test
- [ ] Unit `focus` passes
- [ ] Typing never lands in a field other than the focused one without `receivedBy`
- [ ] Error messages never name the typed key
