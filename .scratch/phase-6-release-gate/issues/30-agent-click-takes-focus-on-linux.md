# 30: An Agent's click does not take the Person's focus on Linux

**What to build:** On Linux, a Person who types in another window keeps the focus and loses no key while the Agent clicks in its Space.

**Blocked by:** 16 (the script for the focus guard; its code is merged)

**Status:** ready-for-agent

**What is known:** Found by tickets 11 and 16. `activateBeforePress` in `extension/src/background/focus-client.ts` asks for the focus before each press. On X11 the Agent's window came to the front. On Wayland (mutter) it took the focus when the Person had just typed in another window of the same browser, and 40 keys typed after the click were lost. macOS does not take this path. The Technical specification describes the request, but not this effect.

- [ ] It is known, with a test or a recorded measurement, what fails without the request, per display mode (headless, Xvfb, openbox, Wayland)
- [ ] The Agent's click, typing, drag and native select work in a Space that has not got the focus, in each display mode
- [ ] A Person who types in another window of the same browser, and in another program, loses no key while the Agent clicks: tested on openbox and on Wayland
- [ ] Where one display mode cannot do both, the ticket says so, and the documents tell the Person
- [ ] The Technical specification describes the behaviour
