# 01: Flaky e2e files on hosted CI

**What to build:** Find and fix why these e2e files fail once and pass on retry, without loosening a test. Seen in hosted runs 50973245542, 50979665362, 50981972052, 50984609824, 50987436356, 50989760455 and 50992285307 on 2026-12-22.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

| File | Where | What is known |
| --- | --- | --- |
| `results` | macOS, macOS Brave | Run 50989760455 showed that the wheel scrolled the whole page, not the box under the pointer, while the tool said `scrolled: true`. `browser_scroll` now moves the pointer there first, and reports what moved; `scrolled` is false if the target did not. The report is tested. Whether the pointer move cures the cause is not known: it only ever failed on macOS |
| `run-stop` | macOS | Teardown got `EPERM` for a process group that had exited. Fixed in the harness; confirm |
| `restore-spaces` | macOS, macOS Brave; openbox; locally headless under load | Two causes, both fixed in the test. It read tab addresses before the restored tabs started to load. And after the extension reload it looked for a Saved Space that the running Agent reopens as soon as it reconnects, as the Technical specification says; the row could be gone before the Overview showed it. No Space was lost: it was open in a new window. The test now checks the reopened Space, and checks the Saved Spaces list with a Space the Person held, which nobody may reclaim. Reproduced locally in 2 of 48 runs; confirm |
| `foreign-extension` | macOS, macOS Brave | Product defect, fixed with a test. Chrome refuses attach and detach while another extension's frame is on the page. The attach was not tried again, and a refused detach left our own attachment behind, which locked the Agent out of the tab. Confirm on macOS. Passed first time on both macOS jobs in runs 50989760455 and 50992285307 |
| `harness-smoke` | macOS Brave, Wayland | On Brave the temporary folder was still there after teardown. In run 50987436356 on xvfb (two shards), the first click did not reach the page. Chrome drops input before a page's first commit; the harness now starts it with `--allow-pre-commit-input`. Not reproduced locally, so confirm. The leftover temporary folder on macOS Brave came back in run 50992285307. Teardown killed Chrome's remaining helper processes but did not wait for them to be gone before it removed the folder, so one could make it again. Fixed in the harness with a test; a helper that stays is now a teardown error. **Not proven** to be the macOS Brave cause: if the folder is left again, the failure lists what is in it |
| `overview` | Linux x64 headless, macOS | The test could pick up the old Overview while its window was closing. Fixed in the test; confirm. In run 50987436356 (x64 headless), the card still said "Agent driving" after Stop. Product defect fixed with a test: when an Agent claimed a Space while its menu was open, "Stop and close Space" moved to where "Stop agent, keep window" had been. It is the likely cause of the Stop failure; confirm |
| `acceptance` | macOS Brave; locally under load | **Open:** on macOS Brave, browser start once passed the 30 s limit; no cause is known and nothing was changed for it. Locally: the 120-event typing burst passed its input deadline; it takes about 8.4 s on an idle machine. Once, run alone locally, 119 of the Agent's 120 key events were seen. Product defect, fixed with a test: when the page or Chrome was too busy to handle a step within its 1.5 s permit, the overlay refused the Agent's own event and the tool still reported success. A lost key-down lost a character. The permit is now judged by when Chrome took the input, a refused key, text or mouse-move step is sent again, and a refused press or release gives `INPUT_INTERRUPTED`. Confirm |
| `screenshot-settle` | Brave, Linux and macOS | Brave changes the colours a web page reads from a canvas. The test now reads them on the extension page. Confirm |
| `emulation` | Wayland, macOS Brave | Wayland: the Dock's Give back button was not found after Take over. macOS Brave: the cross-site frame was missing. Both fixed in the test: Chrome holds back `resize`, and so the Dock's move, while a window is covered, so the test brings it forward first; and it waits for the cross-site frame. Confirm |

- [ ] Each file has a known cause and a fix, or an explicit decision by the owner
- [ ] No file needs a retry in three full CI runs in a row

**Also seen:**

- The overlay only removes an iframe whose `src` names another extension. A frame that goes there later stays, and Chrome then refuses the debugger until it leaves.
- `browser_scroll` takes about 580 ms locally. It took 350 ms before it waited for drawn frames and moved the pointer first.
- A permit has an end but no start: a Person's matching event that Chrome took before the permit, and that a busy page handles during it, is let through. It was so before this ticket.
- The harness starts Chrome with `--allow-pre-commit-input`, so no e2e test shows that Chrome drops a Person's click before a page's first commit.
