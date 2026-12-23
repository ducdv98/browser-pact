# 33: The focus is given back only when an Agent's press took it

**What to build:** On Linux, a Person who moves the focus on purpose keeps it where they put it, and their keys never go to a window that they left.

**Blocked by:** 30 (merged)

**Status:** ready-for-agent

**What is known:** Found by the independent review of ticket 30, on openbox, compared with the code before it. The code is `keepFocusThroughPress` and `giveBack` in `extension/src/background/focus-client.ts`. Returning the focus after a single press works.

- [ ] **A Person's keys do not land in a window that they left.** While the Agent clicked about every 85 ms, the Person went from their browser window to another program on X11. The focus "returned" to the browser window, and 13 or 14 of 15 letters meant for the other program landed in the Person's own web page (4 of 4 runs). Before ticket 30 they were lost, but reached no page. A press at which no browser window has the focus must not extend an earlier loan
- [ ] **A Person can go to the Space while the Agent clicks steadily.** The old window took the focus back in 4 of 4 runs; before ticket 30 the Person stayed in the Space in 4 of 4
- [ ] The gain of ticket 30 is kept: its tests pass unchanged, and its measurement in the same browser is repeated on openbox and Wayland
- [ ] Both cases have a test that failed before the fix, with a steadily clicking Agent, that does not depend on fixed pauses
- [ ] The Technical specification and the README name the limit for windows that the extension cannot see: an incognito window or one of another profile lost the focus for good after one click (4 of 4, also before ticket 30)
