# 39: The tests pass on hosted Linux desktops

**What to build:** Every e2e file passes the first time on hosted Linux: headless, Xvfb, openbox and GNOME Wayland. Each cause is found and fixed in the product, or in the test when the test is wrong.

**Blocked by:** None

**Status:** resolved (one box stays open: the cause of the one failure of `record-first-frame` is not proven; it passed all 12 hosted rounds since)

**Where it comes from:** hosted run 51669434325 on 250cbe0. "Twice" means that the retry failed too.

- [x] `claude-session` on x64 headless hung until the job's 20 minutes were over. Whatever hangs, the file ends by itself in a time limit. **Done:** hosted run 51697117301, five rounds, headless
- [x] `take-over`, "a tool that a closed tab or Stop ends says once how much input went out": `INPUT_INTERRUPTED` instead of `STOPPED` (openbox and Xvfb, twice). **Done:** hosted run 51697117301, five rounds, openbox and Xvfb
- [x] `take-over`, "an action that Stop or a closed tab ends after a press says how much input went out": `true !== false` at line 374 (Xvfb, twice). **Done:** hosted run 51697117301, five rounds, openbox and Xvfb
- [x] `person-focus` on Wayland, twice: three tests, the Person's window does not get the focus back. It passed 16 local Wayland runs of ticket 33. **Done:** hosted run 51696898083, five rounds
- [x] `screenshot-settle` on Wayland, twice: "The page never changed in time; last: 425 ms". **Done:** hosted run 51696898083, five rounds
- [x] `files` on openbox, twice: a page got no files of an ordinary folder that was dropped. **Done:** hosted run 51697117301, five rounds, openbox
- [x] `site` on openbox and Xvfb, twice: "The controls should fade and show the Dock in the video". **Done:** hosted run 51697117301, five rounds, openbox and Xvfb
- [x] `human-input-race` on Wayland, twice: "The Dock should have moved during the action". **Done:** hosted run 51696898083, five rounds
- [ ] `record-first-frame` on Wayland, passed on retry: the Dock should have stayed hidden. **Open:** it passes (hosted run 51696898083, five rounds), but the cause is not proven, see below
- [x] A product defect has a test that fails without its fix; no test is skipped or loosened. **Done:** the unit test in `focus-guard.test.ts` and "a Person who goes on typing after a pause" in `person-focus.test.ts`, which failed 2 of 2 with `keyTyped` switched off. What two tests now allow is under the decisions
- [x] The files above pass five times in a row on their hosted platform. **Done:** hosted run 51697117301, five rounds, and hosted run 51696898083, five rounds

## What was found

The hosted machines use the pinned Chrome 159; the local runs of ticket 33 used 161. The Wayland focus failures come from that, not from the speed of the machine. The other causes show here with either version.

- **`claude-session`, test.** The test looked every 50 ms and then every 1 ms for temporary files that are there for about 0.13 s. If it came too late, it looked for ever, while the script waited for an answer. With a look 2.5 s late the hang is the same here. Now a file watcher sends the signal, each wait for an end has a limit of 40 s, and the script is killed when its test ends.
- **`take-over`, test.** The real mouse of an X11 display rests in the middle of the screen, over the page. When a press brings a window to the front, X reports that mouse again, also between the press and the release of the test's click on Stop. For the Dock the Person had then left the button, so Stop never ran and the action went on to its own end. That gave `INPUT_INTERRUPTED` and `true !== false`. A Person has one mouse, so ticket 37 has no defect here. The test now puts the real mouse on the button too.
- **`site`, test.** The same mouse rested on the video, so its controls stayed.
- **`files`, limit of Chrome.** Chrome gives a page no folder while other windows cover its window completely; openbox puts all windows in one place. Behind: no files; in front: the files; behind again: none; a single file always arrives. The test brings the page to the front. The limit is in the specification.
- **`human-input-race`, test.** Chrome lays out a page behind another window late on Wayland, so the test counted an older change of size too.
- **`record-first-frame`, test, cause not proven.** Such a late change also moves the page on the screen, and the Dock follows the mouse by its place on the screen. The failure did not come back in 12 hosted runs before the change or in 6 local ones. The window now comes to the front first.
- **`screenshot-settle`, test.** The fade of 400 ms begins and ends with a drawn frame, and ended 416 and 425 ms after the request; the test allowed 415. A picture waits for animations that end within 500 ms, so the test now uses that. The check of the picture is the same.
- **`person-focus`, product.** Chrome 150 to 160 on Wayland asks mutter for the focus with the serial of the last real key, which belongs to the window that lost it, and mutter refuses. Chrome 161 uses the serial of the focus itself. Seen in the Wayland messages of 159 and 161. The extension gave up after 1 s, so a Person who typed later lost every letter. Now it asks for up to 10 s, and after that at each key that the page reports: one letter is lost.

## Decisions for the owner to review

- **On Wayland with Chrome before 161, `person-focus` types a letter until the focus is back.** The compositor accepts nothing else there (proof above). All other platforms and versions must give it back without a key, as before. Alternative: pin Chrome 161 once it is stable, which would hide the limit that people with 159 have today. Undo: `needsKey` in `person-focus.test.ts`.
- **The extension asks for 10 s there, until the Person's mouse moves in the Space.** Asking only after a reported key failed in 10 of 10 runs, because Chrome does not always pass the key on to the page. Price: a Person who clicks in the tab strip or address bar of the Space in those 10 s can be sent back once. Undo: let `needsKey` in `focus-client.ts` return false.
- **The fade in `screenshot-settle` may end up to 500 ms after the request, where the test allowed 415.** The product promises to wait that long. Alternative: a shorter fade, which a slow machine could finish before the picture is asked for. Undo: pass 415 in `screenshot-settle.test.ts`.
- **Only the tests that need it move the real mouse.** Alternative: park it for all X11 runs, which would no longer try the Agent's input with a mouse that rests on the page.

## Checks

On 92b662d (the code of fcc0e49): the hosted runs above, each file once headless here, and 743 unit tests without `check-g0`. On 8ed04bd, with the same product code: `person-focus` here on Wayland with Chrome 161 (3 runs) and on openbox with 161 and 159 (2 each), and a hosted round of five with the same result. Codex was not available, so the review on both axes was by the author only.

## After the independent review (2026-12-25)

A reviewer who had not written the code read the changes of 38, 39 and 41. One fault and three smaller points, all fixed:

- **Product (39): a Person who used the Space on purpose was sent away by their next key.** The memory of a focus that could not be given back outlived Take over with Give back, and a click in the page. Seen on GNOME Wayland with Chrome 159. A click in the page or on the Dock, and any change of control, now ends it. Tests: "a Person who uses the Space after a click of the Agent stays there when they type" in `person-focus` (failed before, both ways) and the unit test in `focus-guard`.
- **Product (39): the rule "a key brings the focus back" also held on X11 and with Chrome 161 and later,** which the documents did not say and which is not needed there. It is now limited to Wayland with Chrome before 161. The unit test expected a return after a key there too; it now expects none.
- **Product (38): after Take over the watcher of a page kept the last parts that held the text,** also removed ones. It now lets go of them 10 s after nobody asked. Test: `page-watch`.
- **Gate (41): `check:g6` did not notice when the job with the checks of G1 to G5 was missing.** It now asks for `E2E (gates, 1/1)`. Test: `check-g6`.
