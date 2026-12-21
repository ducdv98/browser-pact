# 11: GNOME focus guard

**What to build:** On GNOME Wayland a Space window opens without taking focus: the extension's `quiet` lease makes the Broker run the one fixed `gsettings` command for at most 3 s, restore the Person's value only if still `strict`, record the original on disk first and repair at next start, release within 800 ms on shutdown. X11 window activation before presses and the Wayland stop after two refusals included. `gnomeFocusGuard: false` turns it off.

**Blocked by:** 01

**Status:** done

- [x] Command runner injected; no request data reaches the command line
- [x] Already-strict, crash repair, lease expiry, off switch and shutdown covered
- [x] Agents cannot send `quiet`
- [x] `focus-guard` unit tests pass
