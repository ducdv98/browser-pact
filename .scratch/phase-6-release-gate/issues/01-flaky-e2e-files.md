# 01: Flaky e2e files on hosted CI

**What to build:** Find and fix why these e2e files fail once and pass on retry, without loosening a test. Seen in hosted runs 50973245542, 50979665362 and 50981972052 on 2026-12-22.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

| File | Where | What is known |
| --- | --- | --- |
| `results` | macOS, macOS Brave | `browser_scroll` returned before the page moved. Fixed in the product; confirm over several runs |
| `run-stop` | macOS | Teardown got `EPERM` for a process group that had exited. Fixed in the harness; confirm |
| `restore-spaces` | macOS; locally headless under load | Cause unknown |
| `foreign-extension` | macOS Brave | `DEBUGGER_ATTACH_FAILED: Cannot access a chrome-extension:// URL of different extension`; may be a gap in the attach retry, so a product defect |
| `harness-smoke` | macOS Brave, Wayland | On Brave the temporary folder was still there after teardown |
| `overview` | Linux x64 headless, macOS | On macOS the new Overview window was missing from the window list (`type` undefined) |
| `acceptance` | locally under load | The 120-event typing burst passed its input deadline; it takes about 8.4 s on an idle machine |

- [ ] Each file has a known cause and a fix, or an explicit decision by the owner
- [ ] No file needs a retry in three full CI runs in a row
