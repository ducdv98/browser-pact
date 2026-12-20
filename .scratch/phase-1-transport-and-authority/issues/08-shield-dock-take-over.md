# 08: Shield, basic Dock and take over

**What to build:** The Person always has control. While an Agent drives, the Person's page input is blocked; the Dock shows who drives and offers Take over, Pause, Resume, Stop and Give back; and the toolbar icon, hotkey and Chrome's debugging bar Cancel also take over.

Parent spec: `.scratch/phase-1-transport-and-authority/spec.md`.

**Blocked by:** 04

**Status:** done

- [ ] Shield blocks trusted pointer, keyboard, wheel, touch, clipboard and `beforeinput` events from `document_start`, Dock exempt, and removes itself within 2 s if the extension dies
- [x] Dock lines, buttons and Agent label per control state as specified; clicks act only when trusted
- [x] Take over rejects queued commands, lowers the Shield and gives the Agent `USER_IN_CONTROL`; Stop gives `STOPPED` and clears ownership
- [ ] Toolbar icon, `Alt+Shift+E` and debugging-bar Cancel act as Take over
- [x] New unit tests for Dock states and an e2e take-over/give-back test pass
