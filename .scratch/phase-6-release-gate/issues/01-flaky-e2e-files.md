# 01: Flaky e2e files on hosted CI

**What to build:** Find and fix why these e2e files fail once and pass on retry, without loosening a test. Seen in hosted runs 50973245542, 50979665362, 50981972052, 50984609824, 50987436356, 50989760455, 50992285307, 51006428671, 51022551118 and 51046433747 on 2026-12-22. Runs 51027803070 and 51036038677 were clean on f627d87.

**Blocked by:** None (can start immediately)

**Status:** resolved (by the owner's rule of 2026-12-26, see the last sections; a few rare failures stay without a known cause)

| File | Where | What is known |
| --- | --- | --- |
| `results` | macOS, macOS Brave | Run 50989760455 showed that the wheel scrolled the whole page, not the box under the pointer, while the tool said `scrolled: true`. `browser_scroll` now moves the pointer there first, and reports what moved; `scrolled` is false if the target did not. The report is tested. Whether the pointer move cures the cause is not known: it only ever failed on macOS In run 51006428671 (arm64 headless once, macOS Brave twice, which failed the job) a wheel moved nothing. Product defect, fixed with a test: Chrome passes a wheel that an iframe did not use up to the page only after it has answered the step, and the input gate was closed by then, so Chrome dropped the scroll. Locally 10 of 121 scrolls over an iframe were lost before, none after. The macOS Brave failure was another cause, seen again in run 51022551118 on both tries: its window is small, so the page centre was over an iframe that the test had just given room to scroll. Fixed in the test, reproduced in a 1024 px wide window. Confirm |
| `run-stop` | macOS | Teardown got `EPERM` for a process group that had exited. Fixed in the harness; confirm |
| `restore-spaces` | macOS, macOS Brave; openbox; locally headless under load | Two causes, both fixed in the test. It read tab addresses before the restored tabs started to load. And after the extension reload it looked for a Saved Space that the running Agent reopens as soon as it reconnects, as the Technical specification says; the row could be gone before the Overview showed it. No Space was lost: it was open in a new window. The test now checks the reopened Space, and checks the Saved Spaces list with a Space the Person held, which nobody may reclaim. Reproduced locally in 2 of 48 runs; confirm |
| `foreign-extension` | macOS, macOS Brave | Product defect, fixed with a test. Chrome refuses attach and detach while another extension's frame is on the page. The attach was not tried again, and a refused detach left our own attachment behind, which locked the Agent out of the tab. Confirm on macOS. Passed first time on both macOS jobs in runs 50989760455 and 50992285307 In run 51006428671 (openbox) the test opened its ordinary tab in the focused Space window, where the iframe is removed. Fixed in the test, reproduced by focusing the Space first |
| `harness-smoke` | macOS Brave, Wayland | On Brave the temporary folder was still there after teardown. In run 50987436356 on xvfb (two shards), the first click did not reach the page. Chrome drops input before a page's first commit; the harness now starts it with `--allow-pre-commit-input`. Not reproduced locally, so confirm. The leftover temporary folder on macOS Brave came back in run 50992285307. Teardown killed Chrome's remaining helper processes but did not wait for them to be gone before it removed the folder, so one could make it again. Fixed in the harness with a test; a helper that stays is now a teardown error. **Not proven** to be the macOS Brave cause: if the folder is left again, the failure lists what is in it In run 51006428671 the folder was left again on macOS Brave and held only Brave's own empty folders, made after the removal. Teardown now also ends browser processes that left Chrome's process group. Confirm |
| `overview` | Linux x64 headless, macOS | The test could pick up the old Overview while its window was closing. Fixed in the test; confirm. In run 50987436356 (x64 headless), the card still said "Agent driving" after Stop. Product defect fixed with a test: when an Agent claimed a Space while its menu was open, "Stop and close Space" moved to where "Stop agent, keep window" had been. It is the likely cause of the Stop failure; confirm |
| `acceptance` | macOS Brave; locally under load | On macOS Brave, browser start passed the 30 s limit in runs 50984609824 and 51046433747. Both times it was the first start after Brave was installed, and Brave's log shows it downloading an update to itself; none of the other 34 saved Brave logs shows that. The harness and the scripts now start the browser with `--disable-brave-update`. **Not proven:** every first start is also a cold one, and the 30 s limit is unchanged. Confirm. Locally: the 120-event typing burst passed its input deadline; it takes about 8.4 s on an idle machine. Once, run alone locally, 119 of the Agent's 120 key events were seen. Product defect, fixed with a test: when the page or Chrome was too busy to handle a step within its 1.5 s permit, the overlay refused the Agent's own event and the tool still reported success. A lost key-down lost a character. The permit is now judged by when Chrome took the input, a refused key or text step is sent again, and a refused mouse step gives `INPUT_INTERRUPTED`. Confirm |
| `screenshot-settle` | Brave, Linux and macOS | Brave changes the colours a web page reads from a canvas. The test now reads them on the extension page. Confirm |
| `emulation` | Wayland, macOS Brave | Wayland: the Dock's Give back button was not found after Take over. macOS Brave: the cross-site frame was missing. Both fixed in the test: Chrome holds back `resize`, and so the Dock's move, while a window is covered, so the test brings it forward first; and it waits for the cross-site frame. Confirm |
| `release-smoke` | macOS Brave | Run 51006428671, both tries, which failed the job: the temporary folder was not empty while it was removed. It uses the same browser teardown as `harness-smoke`, so the same fix should cover it. Confirm |

- [x] Each file has a known cause and a fix, or an explicit decision by the owner. Four causes are likely and not proven, as the table and the run history say: `results` (the wheel on macOS), `acceptance` (the first start of Brave), `input-blocked` (the click on a scrollbar on Wayland), and `record-first-frame` (ticket 39). None of them came back in these three runs
- [x] Replaced by the owner's rule in the last section, and met by run 51952279277 on be00c4b, 31 of 31 jobs without a retry. The old text: no file needs a retry in three full CI runs in a row: so on c5c37ab (51857330512, 51862107612 and 51870816380, 31 of 31 jobs each), but not on edc0b95, see the last section

**Runs after the last fixes:** Run 51067270211 (13, on 3cabe02) had no failure and no retry, but does not count: two macOS jobs and macOS Brave got no machine, and one Linux job passed its 20-minute limit because the Ubuntu mirror sent its packages at 65 kB/s (16 minutes, where 1 s is normal). The workflow now ends a download after 90 s and tries another mirror.

Run 51071981253 (14) was not clean: the new Dock click test in `take-over` needed a retry on x64 headless. The cause is a product defect, ticket 23. The three runs start again after it is fixed. A macOS typecheck also got no machine.

**Runs on 2026-12-25, with all tickets up to 42.** None counts yet:

- 51713531061 on a4ea56c: a press on the Dock told as `INPUT_BLOCKED` (ticket 40), a click on a native list on macOS (ticket 42), and two tests that did not wait: the phone link in `input-blocked` and the window in `dock-persistence`. All fixed.
- 51719637004 on d2715e1: 25 of 31 jobs passed, 6 macOS jobs got no machine. `pause` on macOS needed a retry. **Product defect, fixed with a test:** when the browser stood still for longer than a permit lasts (1.5 s) just before a step, the whole action ended with "The input permit expired", although nothing of the step had gone out. The step now starts again with a new permit, until the input deadline. Test: `input-deadline`, "an action goes on after the browser stood still ...", which holds back each opening of the gate in turn for typing, a click and a drag, and failed at the first one before.
- 51725595066 on 4a200f9: 27 of 31 jobs passed, 4 macOS jobs got no machine. `results` on macOS needed a retry: "a tab of the Agent is not told as opened by the page" heard nothing with the first result. **Test, and a gap in the specification:** a page that takes over 1 s to answer does not hold a result back, and its news comes with the next one. The page was behind two new tabs. With an answer held back for 1.5 s it is the same here: nothing with the first result, the tab with the second. The test now asks until it hears of the tab, and still checks that it is told once and that the Agent's own tab is not.
- 51730479545 on 4c7f994: **clean, 31 of 31 jobs**, the first one.
- 51734100345 on 4c7f994: 27 passed, 4 without a machine. `overview` with openbox had no preview: a product defect, ticket 43.
- 51738636347 on 4c7f994: 27 passed, 4 without a machine. On Wayland a click of `input-blocked`, aimed at the page's scrollbar, landed on the page. **Not reproduced** in 325 more rounds on hosted Linux machines, 80 of them on Wayland (51742515703, 51744443341). Most likely the new window got its last size after the test had measured it, as in `dock-persistence`. The test now brings its window to the front first, and tells the sizes if it fails again.
- 51753412428, 51758311535 and 51762616870 on 92b3fba: none clean, and 14 macOS jobs got no machine. Four causes:
  - `agent-field` failed on every macOS machine that ran it. **Test, from ticket 43:** these machines ask for reduced motion, and the test read the state right after it had turned that off. It now waits for it, and Chrome starts with reduced motion on every machine, so it fails locally too without the wait.
  - `emulation` on x64 Linux needed a retry. **Product defect, fixed with a test:** `browser_emulate` with `reset`, refused with `USER_IN_CONTROL` just after Take over, had already made the engine forget the emulation, so Give back restored nothing. A refused `browser_intercept` was even told as done. A change now counts only when Chrome took it, and changes run one after the other (`tests/unit/emulation.test.ts`).
  - `human-input-race` on macOS needed a retry: a press meant for the moved Dock reached the page. **Test:** in 16 of 104 rounds on macOS (51768485499) the Dock had not moved yet when the test noted its place, so the press went below the page's smaller view. The test now waits for the Dock.
  - `dock-click-pointer` on macOS Brave needed a retry. **Test:** it waited 2 s for the answer to a native drag that may take 8 s. This one test now waits 11.5 s; the product's limit is the same.
- 51785889259, 51790404993 and 51797977664 on 0f222df: the first was not clean, the second and third were clean (31 of 31). Two causes, both in tests:
  - `emulation` failed on Wayland. A new window there can be 1260 x 734 for a moment before it is 1280 x 757 (6 of 55 local rounds), and the test noted the first size as the normal one. It now waits until the size stays.
  - `input-deadline` on macOS needed a retry: the held button is let go 4.6 to 5.0 s after the drop on a busy local machine, and the test waited 5 s. The action and its cleanup may take 7.1 s; this one wait is now 10 s. The product's limits are the same.
- 51810660393, 51814624161 and 51819280414 on 4ac63da: only the third was clean. Two causes, both in tests:
  - `emulation` (capture in flight) failed on macOS Brave and needed a retry on macOS. After Take over the page had its own user agent and pixel ratio, but still the phone's size: the overview covered its window, and Chrome can keep the size of a hidden page. In a probe (51826954004) that was so in 4 of 20 rounds, and in front the size was right within 61 ms in all 20, so a Person never sees it. The test now keeps the Space in front. After that, 1 of 30 rounds on macOS (51828150969, 51830122444) still failed with "The capture should end": the test slowed the overview's own pictures down too, so one followed the other for 4.7 of the 5 s it waits, even locally. It now slows and counts only the Agent's screenshots.
  - `input-deadline` on Wayland needed a retry: a question to the page got lost while it loaded again. The test now asks again.
- 51842624017, 51850424552 and 51853563827 on 72cf04d: the first two were clean (31 of 31), the third needed one retry. The cause was in a test:
  - `dock-persistence` on macOS Brave: Tab in a cross-site frame did not lead to the Dock. The test pressed it when the frame's document was there, but the frame's shield comes a moment later. With that message 300 ms late it fails the same way locally. The test now waits for the shield.
- **51857330512, 51862107612 and 51870816380 on c5c37ab: all clean, 31 of 31 jobs, no retry of a test.** 1, 6 and 19 times a macOS job got no machine and was started again.

**Also seen:**

- The overlay only removes an iframe whose `src` names another extension. A frame that goes there later stays, and Chrome then refuses the debugger until it leaves.
- `browser_scroll` takes about 580 ms locally. It took 350 ms before it waited for drawn frames and moved the pointer first.
- A permit had an end but no start: a Person's matching event that Chrome took before the permit, and that a busy page handles during it, was let through. Fixed in ticket 03.
- The harness starts Chrome with `--allow-pre-commit-input`, so no e2e test shows that Chrome drops a Person's click before a page's first commit.
- Take over in the middle of an action attached the debugger again, and it stayed while the Person was in control. Found in review of the wheel fix; fixed with a test in `take-over`.
- When the Person clicked the Dock while the Agent typed, the press took the focus off the field, so the Agent's next key went to the Dock and the Agent got `INPUT_BLOCKED` (a dialog is probably open) instead of `USER_IN_CONTROL`. Product defect, fixed with a test in `take-over`: a press on the Dock no longer moves the focus. The test failed 3 times of 3 before.
- Browser teardown in the harness ended every process whose command line contained the test's temporary folder. That could hit a recording export's own browser during a browser restart, or a `tail -f` on a log. Fixed with tests in `harness-smoke`: outside Chrome's process group it ends only a process with an option that names the folder, and never one whose `--user-data-dir` is another profile.
- Teardown signals process ids it has just read from `ps`. If one ended and its id was reused in the few milliseconds between, the wrong process would be hit. Left as it is: both systems give out ids in order, so that needs a full wrap in that time.
- Found in review of the commits after b593cbc, product defects fixed with a test that failed first, unless noted:
  - Cleanup of an action that Take over ended could open the native gate during the next action, after Give back. The next one now waits for it, and an ended action no longer waits out a step's delay or an answer that Chrome never gives (`take-over`).
  - Checked and not a defect: a refused detach does not leave the Person's input blocked. When another extension's frame arrives, Chrome ends the debugger session itself, and that opens the native gate; seen with a real frame.
  - A frame that stopped answering after a wheel kept the native gate open for about 3.7 s. It is now at most 0.9 s for each document (`results`).
- Found in the same review, older than these commits, fixed in ticket 03:
  - When Chrome never answers a mouse press that was sent, the Agent gets a bare `TIMEOUT` from the Space's queue, not `INPUT_INTERRUPTED` with the dispatched count.
  - If the action ends right after a native drop, the held button may not be released.

## Independent review of the last changes

On 2026-12-26 Codex read everything since 3b52957 twice, against the standards and against the tickets (40, 42, 43 and this one).

Fixed, each with a test that fails without the fix (`tests/unit/emulation.test.ts`, `tests/unit/dock.test.ts`):

- **`browser_emulate`:** when Chrome refused a part of a change, the new size could stay, if the emulation of before had none.
- **`browser_intercept`:** a rule was told as set although a cross-site frame had not taken it, for example because the Person had just taken over. Only a frame that is gone is passed over now.
- **`browser_intercept`:** a request during a refused removal of its rule went to the real server. The rules of before now answer until Chrome has taken the change.
- **The window in front (ticket 43):** a window that had the focus only for a press of the Agent still counted as in front, when the focus went back to another program. The extension now asks Chrome after the half second.
- **`dock-click`:** the loop in which the Person presses keys could have run zero times. The test now asks for at least one.

Codex then read these fixes too. Fixed from that, with tests in `tests/unit/emulation.test.ts`: the rules of before answer first, so that overlapping rules keep their order during a change; a frame that went away without a word no longer blocks each later change; a change that a short Take over interrupted is not told as done; and a refused change is undone before the next one begins.

Not changed, with the reason:

- **Two findings of that second reading:** a window that loses the focus to another program in the few milliseconds between the half second and Chrome's answer does not count as in front, so its dots stand still; and in `dock-click` the last key press can come just after the typing ended.

- **A frame that changes its process under an extension from before `frameSession`:** such an extension cannot say where the frame is. Both parts are updated together. A known limit.
- **Longer waits in `results`, `dock-click-pointer` and `input-deadline`:** each is longer than what the product itself allows or needs on a cold machine, and the product's limits did not change. The tests still fail with the defect they guard against (`results`: tried, ticket 40).
- **`person-focus`, `kept-page`, `agent-field`, `emulation`:** the tests now expect what macOS, Brave or Chrome do by themselves; the reasons are in tickets 40, 42 and above. `browser_select` runs on macOS in the same test.

## Full runs on edc0b95: none of three clean

After the fixes above, three full runs on edc0b95 (2026-12-26). In each run one file needed a retry. In the first run a Wayland job also failed before any test: the display server took 10.5 s to start and the script waited 10 s; it now waits up to 30 s. Six macOS jobs of the other two runs got no machine and did not run.

| Run | File | What is known |
| --- | --- | --- |
| 51893165210 | `dock-click-pointer`, macOS Brave | Clicks on Pause got lost in three of five parts that share one browser. **Cause not known.** Not seen again: 18 of 18 rounds pass on macOS Brave (51903873509, 51908410849, 51906785694), and 6 of 6 on c5c37ab (51903847568). One idea was tried and is wrong: that the dots stand still when Chrome does not have the focus (12 of 12 pass with that forced, 51906733098). The test now tells the state of the page and the windows when a click is lost |
| 51896524666 | `overview`, openbox | A fault of Chrome, as often before these fixes as after: ticket 43 |
| 51900299001 | `results`, a frame that goes away, macOS | The page did not answer for about 3 s; the tool said so, and that nothing was sent. **Cause not known.** Not seen again in 11 finished rounds on macOS and macOS Brave (51903898516; one job reached its time limit in its last round) and 3 local ones |

So the three clean runs on c5c37ab were partly luck.

## Lost clicks on the Dock: one cause fixed, one limit left

Three full runs on 2adc8e5: 51911540530 and 51920640491 clean, 51917772314 not (`dock-click`, "after a frame of the page has loaded during the action", macOS Brave, passed on its retry). So a click on Pause got lost again.

Traces on macOS Brave with one busy process beside the browser showed two causes:

- **A gap in the product, fixed in dc7389f.** The gate opened between two steps, looked whether the Person's mouse moved, and did not look again. A mouse that set off just after that was known to the worker, and the next step closed the gate all the same, 1 to 120 ms later. When the machine stalled then, the click was lost. The gate now looks once more right before it closes, and then follows the mouse, within the same 1 s for an action as before. Test: `dock-click-pointer`, "one click works on the Dock when the mouse sets off between two steps and Chrome is slow to close the gate": 6 of 6 fail without the fix, 6 of 6 pass with it. The gap was there on c5c37ab too.
- **A page or browser that stands still for more than about half a second in the middle of a step.** The gate is closed then, and the worker hears of the mouse only after the click. Five traces show it, with 0.3 to 1.6 s of silence. The extension cannot prevent it: the closed gate is what keeps the Person's input apart from the Agent's.

| Rounds | Without the fix | With the fix |
| --- | --- | --- |
| This machine, all pages frozen for 0.3 to 0.7 s at random times: a click on Pause lost | 3 of 30 | 0 of 30 |
| macOS Brave with a busy process: a click lost | 5 of 89 | 3 of 94, each during a freeze |

The hosted numbers are too close to show an effect. The new test and the frozen pages on this machine show it.

The earlier suspicion that the change of the window in front (cc38184) causes it is wrong: with the dots always still, which is all that this change can do, 42 of 42 rounds passed.

**Not explained:** in two of the 94 hosted rounds with the fix, the Agent did not go on after Resume: a drag call got no answer for 60 s, which fits a click on Resume that was lost, and a slow text did not go on although the worker got the Resume. Neither was seen in the 89 rounds without the fix, and neither came back in the next 37 hosted and 30 local rounds. I found no way in the code in which the fix could cause it, and that is not a proof.

Codex read the fix twice. Fixed from that: the check comes right before the closing, the step starts again after it, and a mouse at rest is waited for once. Left: a raw key without a target that starts again after the focus went from a frame to the page can later fail with `PAGE_NAVIGATED`. The same can happen after a hold for the Dock, as before.

## The rule for hosted runs (owner, 2026-12-26)

The owner accepted a new rule in place of "no retry in three full runs in a row": a full run on the final code counts when every job passes, with at most one retry, and only of a known rare failure from this list. Any other retry is looked at first.

| File | Where | Cause |
| --- | --- | --- |
| `overview`, first test | openbox | Chrome stops drawing a covered window (ticket 43) |
| `dock-click`, `dock-click-pointer` | macOS, mostly Brave | the machine stands still during a step of the Agent, see above |
| `results`, a frame that goes away | macOS | the page did not answer for about 3 s; cause not known |

**Runs on be00c4b, the final code** (later commits change only these notes):

- 51952279277: every job passed, no retry (one macOS job got a machine only on the second attempt). **This run counts.**
- 51957037938: `phase-four-connection-loss` on Wayland passed only on its retry. It is not on the list above. One click on Pause, on a page that had just opened, did nothing; the Agent sent no input then, so the input gate was open. **Cause not known.** The same test passed 25 of 25 rounds on hosted Wayland after that (51969283919). If it comes back, trace whether the page got the click.
- 51960334062: stopped while two macOS jobs waited for a machine. The other 29 jobs had passed.
