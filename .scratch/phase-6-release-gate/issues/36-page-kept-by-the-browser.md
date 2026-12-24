# 36: A page that comes back from the browser's memory works, and keeps the Person's input out

**What to build:** After a step back or forward to a document that Chrome kept (back/forward cache), the overlay is connected again: the Agent can act, the Dock works, and the Person's input stays off the page during an action.

**Blocked by:** None

**Status:** ready-for-agent

**What is known:** Found by ticket 35; older than its change. After `history.back()` to such a document every click failed with `PAGE_NAVIGATED: The frame has no overlay`, for the 24 s that were tried, until the page was loaded again. The overlay does not connect again. Whether the shield and the Dock work on such a page was not checked.

- [ ] It is known, with a test, whether the Person's input reached such a page during an action before the fix
- [ ] The Agent clicks, types and takes a snapshot on it, also after several steps back and forth
- [ ] The Dock shows the current state, and Take over, Pause and Stop work there
- [ ] The same holds for a frame of such a page
- [ ] The Technical specification describes it
- [ ] The fix starts with a failing test
