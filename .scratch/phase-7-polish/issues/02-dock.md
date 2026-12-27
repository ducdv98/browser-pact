# 02: Frosted glass Dock

**What to build:** The Dock, its tucked tab and its recording mark use the frosted glass style in every control state.

**Blocked by:** 01

**Status:** resolved

- [x] Every control state, light and dark
- [x] Solid with reduced transparency or forced colours
- [x] The blur does not break screenshots, recordings or covered windows

## Comments

Done 2026-12-27. Unit test of the contrast over black and white pages in tests/unit/dock-style.test.ts. The state change now moves the content instead of fading it, which had taken the text below 4.5:1.
