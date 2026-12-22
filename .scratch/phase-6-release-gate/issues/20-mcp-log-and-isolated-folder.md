# 20: MCP server log and the isolated profile folder

**What to build:** Two places where the build differs from the documents, found while the README was written. A maintainer can read in `logs/mcp-<pid>.log` which Agent called which tool, when, for how long and with what outcome; and an isolated profile is where the Technical specification says it is.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] The MCP server writes `logs/mcp-<pid>.log` as the PRD and the Technical specification describe it, with a test that failed first
- [x] The log holds no tool arguments, page data, tokens or typed text, and is readable only by the user
- [x] A log that cannot be written never fails a tool call
- [x] Old logs do not pile up without limit
- [x] Code, tests and Technical specification agree on the folder of isolated profiles; profiles already made in the other folder are not lost without a word

## Evidence

- Both gaps were real. The PRD, the Technical specification and the code were compared; the documents agree with each other, so the code changed.
- `tests/unit/call-log.test.ts` starts the real MCP server against a small fake Broker. It checks the fields, the file mode (0600, folder 0700), that arguments, results, the token and unknown tool names stay out, that a log that cannot be written fails no call, and that logs unused for more than 7 days go. The tests for the log, its privacy, the removal of old logs and the outcome codes failed before the code existed or was corrected.
- `tests/e2e/run-stop.test.ts` reads the log after a real browser run: `ok` for a script that worked, `SCRIPT_ERROR` for one that failed, and no script text, typed text or page address.
- `tests/unit/isolated-chrome.test.ts` checks the folder and the message about an earlier profile. `tests/unit/install.test.ts` checks that installing again and uninstalling keep `isolated`.
- `scripts/isolated-chrome.mjs` was run with headless Chromium in an empty home folder: it refused while a profile was in the earlier folder, and after the move it started and the Broker reported the extension.
- One log line takes about 0.03 ms on the development machine.

## Decisions for the owner to review

- **One JSON object per line** with `time`, `agent`, `tool`, `ms`, `outcome`. Alternative: plain text like the Broker. Why: an Agent name can hold spaces. Undo: change the line in `mcp/call-log.ts`.
- **`outcome` is `ok` or an error code.** A script that failed is logged with its code, although the reply is not an error reply. A code that is not in the known list becomes `ERROR`, so no free text can enter. A tool name that does not exist is logged as `unknown` for the same reason.
- **Logs unused for 7 days are removed** at the first tool call of any MCP server, as recordings are. Alternative: a limit on number or size. Why: the files are small (about 120 bytes per call). The file of one server that runs for very long is not cut. Undo: remove `removeOldLogs`.
- **An earlier profile is not moved automatically.** If `~/.browser-pact-isolated/<name>` exists and the new folder does not, the command stops and prints the commands to move it. Alternative: move it, or start an empty profile with a warning. Why: its browser may still run, and an Agent may be connected to the old path. Undo: remove the check in `profileFolder`.
- **`BROWSER_PACT_ISOLATED_HOME` still chooses another folder**, though no document names it. `BROWSER_PACT_HOME` moves the default folder with the state folder.
- **Deleting `~/.browser-pact` now deletes the isolated profiles too.** This follows from the specified folder. The README says so, and the uninstaller lists `isolated` among the things it kept.

## Review findings not taken

- The write is synchronous: 0.03 ms per call, and no line is lost when the server is killed right after a call.
- A request that the MCP SDK rejects before it reaches a tool (for example `arguments: null`) is not a tool call and is not logged.
- A named pipe in the place of the log, a disk that fills in the middle of a line, a write in the same moment as the removal of an 8-day-old log, and a state folder set inside an old isolated profile: too unlikely in a folder that only the user can write to, and the cost is a log line or a command to correct by hand.
