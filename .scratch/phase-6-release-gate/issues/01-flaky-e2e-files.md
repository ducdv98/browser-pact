# 01: Flaky e2e files on hosted CI

**What to build:** Find and fix why these e2e files fail once and pass on retry, without loosening a test. Seen in hosted runs 50973245542, 50979665362, 50981972052, 50984609824 and 50987436356 on 2026-12-22.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

| File | Where | What is known |
| --- | --- | --- |
| `results` | macOS, macOS Brave | **Open.** After `browser_scroll`, `scrollTop` is still 0. The wait for drawn frames did not fully fix it: it failed again on macOS Brave in run 50984609824. No miss in 66 local scrolls under load. The test now reports where the scroll went. Failed the same way in run 50987436356 |
| `run-stop` | macOS | Teardown got `EPERM` for a process group that had exited. Fixed in the harness; confirm |
| `restore-spaces` | macOS, macOS Brave; locally headless under load | One cause fixed: the test read tab addresses before the restored tabs started to load. Confirm |
| `foreign-extension` | macOS, macOS Brave | Product defect, fixed with a test. Chrome refuses attach and detach while another extension's frame is on the page. The attach was not tried again, and a refused detach left our own attachment behind, which locked the Agent out of the tab. Confirm on macOS |
| `harness-smoke` | macOS Brave, Wayland | On Brave the temporary folder was still there after teardown. In run 50987436356 on xvfb (two shards), the first click did not reach the page. Chrome drops input before a page's first commit; the harness now starts it with `--allow-pre-commit-input`. Not reproduced locally, so confirm |
| `overview` | Linux x64 headless, macOS | The test could pick up the old Overview while its window was closing. Fixed in the test; confirm. In run 50987436356 (x64 headless), the card still said "Agent driving" after Stop. Product defect fixed with a test: when an Agent claimed a Space while its menu was open, "Stop and close Space" moved to where "Stop agent, keep window" had been. It is the likely cause of the Stop failure; confirm |
| `acceptance` | macOS Brave; locally under load | macOS Brave: browser start passed the 30 s limit. Locally: the 120-event typing burst passed its input deadline; it takes about 8.4 s on an idle machine |
| `screenshot-settle` | Brave, Linux and macOS | Brave changes the colours a web page reads from a canvas. The test now reads them on the extension page. Confirm |
| `emulation` | Wayland, macOS Brave | Wayland: the Dock's Give back button was not found after Take over. macOS Brave: the cross-site frame was missing. Both fixed in the test: Chrome holds back `resize`, and so the Dock's move, while a window is covered, so the test brings it forward first; and it waits for the cross-site frame. Confirm |

- [ ] Each file has a known cause and a fix, or an explicit decision by the owner
- [ ] No file needs a retry in three full CI runs in a row

**Also seen:**

- The overlay only removes an iframe whose `src` names another extension. A frame that goes there later stays, and Chrome then refuses the debugger until it leaves.
- Waiting for drawn frames makes `browser_scroll` about 120 ms slower (480 ms instead of 350 ms, locally).
