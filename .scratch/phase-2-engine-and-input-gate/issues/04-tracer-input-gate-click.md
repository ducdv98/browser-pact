# 04: Tracer: native input gate with browser_click and browser_hover

**What to build:** The first end-to-end Agent click. `input.batch` runs at the head of the Space queue: close Chrome's native gate, find the destination document, install a permit there only, dispatch after re-checking Space control, revoke, restore the shield. `browser_click` (button, click count, top-hit check, `force`, `humanlike`, `label`) and `browser_hover` work on the top document. Take over mid-burst gives `USER_IN_CONTROL` and the shield is restored.

**Blocked by:** 02

**Status:** ready-for-agent

- [ ] An Agent click reaches the intended element on the test site
- [ ] Person input is blocked during the burst and works again after it and after take over
- [ ] Permit lifetimes follow the specified timing values
- [ ] A service worker restart or debugger detach leaves input open (fails open)
- [ ] Cursor coordinates and label are relayed to the top frame
