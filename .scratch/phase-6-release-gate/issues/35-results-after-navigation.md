# 35: No click lands on a page the Agent has not seen, and its own navigation is not told as the page's

**What to build:** An input goes only to the document that its target was found in, also with calls sent at the same time, and a result blames the page only for what the page did.

**Blocked by:** 32 (merged)

**Status:** ready-for-agent

**What is known:** Found by the independent check of ticket 32, in headless Chromium, compared with the code before it. Everything that ticket 32 set out to fix held.

- [ ] **A click does not land on the wrong page when calls run at the same time.** Two clicks sent at once, the first one navigates: the second waits in the extension's queue after `readyFor` has checked, and hit the button at the same place of the new page in 13 of 26 (15 of 26 before ticket 32). The Technical specification promises a refusal with `PAGE_NAVIGATED`. The same holds for keys and drags. A direction: send the document of the target with `input.batch`, and let the extension refuse another one
- [ ] **The Agent's own navigation is not told as something "the page did".** `browser_evaluate` with `history.pushState` or `location.href` within about 100 ms of a receipt: 6 of 6, new with ticket 32. The same for `browser_run` and `browser_cdp`
- [ ] **A click on a link that opens another program (`mailto:`) leaves nothing behind.** `navigating` is never cleared after it, so what the Agent does seconds later is still told as the page's (2 of 2)
- [ ] **A click on such a link says that the input was sent.** It ended in `CDP_ERROR: Detached while handling command` or `INPUT_INTERRUPTED` in 7 of 10 (3 of 10 before; the cause is not known)
- [ ] **A child frame that goes away does not make a tool on the main page fail.** With a frame that reloads every 120 ms, 5 of 50 calls failed with `PAGE_NAVIGATED`, "part of it may have been done", although nothing had been sent (6 of 50 with `CDP_ERROR` before)
- [ ] **The tests of tickets 25 and 32 do not depend on the speed of the machine.** By reading: in `results`, "an action on a page that stops answering" (block after 90 ms against a wait of 100 ms), "a receipt waits for a page that reacts" (modal after 60 ms, later ones after 400 ms), "a navigation that starts after the receipt" and "a tab of the Agent" (receipt within 400 ms); in `screenshot-settle`, the picture under 450 ms, and parts that pass on a slow machine without the fix
- [ ] Each fix starts with a failing test
