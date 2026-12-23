# 28: File rules hold for links and folders, and the isolated launcher ends

**What to build:** The Technical specification's rules for host files hold in the cases that ticket 06 found open, and the isolated launcher does not stay open after it gave up.

**Blocked by:** None

**Status:** resolved

**What is known:** Found by ticket 06.

- [x] A write does not follow a link whose target does not exist yet, nor one with a missing folder below it. With `overwrite`, a trace saved to a link to a file in `~/.ssh` created that file (confirmed in the browser)
- [x] Raw `DOM.setFileInputFiles` refuses a folder that contains the home or state folder. The command was accepted; whether a page can read files that way was not shown
- [x] `scripts/isolated-chrome.mjs` ends its browser and itself after "The Broker did not report the extension within 30 seconds"
- [x] Each fix starts with a failing test

## Result

- Links: `checkHostPath` now follows every link itself, also to a place that does not exist yet. Traces, screenshots and saved downloads go through `saveHostFile` in `mcp/host-file.ts`, which makes missing folders one by one and creates the file in the folder that was checked. Reports already pinned their folder and share that code. Recordings and unnamed captures take no path from the Agent. Tests: `tests/unit/path-guard.test.ts` and "no save follows a link into a protected folder" in `tests/e2e/files.test.ts`.
- `DOM.setFileInputFiles`: in the browser, a page with a `webkitdirectory` input read a file in `~/.ssh` of the test's made-up home folder after the command got that home folder, so the defect was real. A folder that contains the home or state folder is refused, and the browser gets the checked place instead of the link. Chromium leaves out the links that it finds inside a folder. Same tests.
- Other raw commands with host paths were refused before and are tested now: `Input.dispatchDragEvent` (`UNSUPPORTED`), `Page.setDownloadBehavior` and `Browser.setDownloadBehavior` (`CDP_METHOD_DENIED`).
- Launcher: it asks the browser to close, then uses SIGTERM and SIGKILL, ends helpers that stay, and exits with code 1. It also reports at once when the browser closes early, and no longer takes "Extension ready" from the log of an earlier start. Tests: `tests/unit/isolated-chrome.test.ts` and "the launcher ends itself and its browser" in `tests/e2e/isolated-profile.test.ts`.

What remains:

- Reading: Chrome opens an uploaded file by its path after the check. A program that swaps the file or a folder in between could still change what is read. The tools cannot pass Chrome an open file.
- Writing: a program that moves the checked folder itself into a protected folder during a save takes the new file along.
- A protected file that has a second hard link outside the protected folders can still be uploaded.
- The rule for `.`-named folders deeper in a project goes by name. Under another mount of the project outside the home folder, which only an administrator can make, `.git` is not known. This was so before.
- After SIGTERM or SIGKILL, which only a browser that does not close gets, its own small folder stays in the temporary directory. A helper that starts and loses its parent within half a second can be missed.

Review by Codex, on Standards and Spec. Fixed: a download saved over itself was emptied; a folder that is another mount of a protected folder was accepted; a failed `ps` kept the browser open; helpers of a browser that closed early were missed. Not changed: an unnamed capture follows a link that the owner put in place of the captures folder, because no tool can write there; `..` in a path to save is applied before links, as before, and the same path is checked and written.

## Decisions for the owner to review

- A link whose missing target lies in an ordinary folder is still followed, as one to an existing folder is; the rules apply to where it leads. The alternative is to refuse every such link. To change it, refuse in `destination` in `mcp/evaluation-file.ts`.
- With `overwrite`, a file with more than one hard link is not replaced, because the other name can be a protected file. The alternative is to follow the path rules only. To undo it, drop the `nlink` check in `mcp/host-file.ts`.
- Folders that a save has to make are now 0700, as the specification says for tools; before, screenshots, traces and downloads made them with the default mode.
- The profile of an isolated browser that did not become ready is kept, because it can hold the person's data.
- `BROWSER_PACT_ALLOW_PATHS` and writing to dot folders: unchanged, still open for the owner (see ticket 06).
