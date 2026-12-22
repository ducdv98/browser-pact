# 13: README and document checks

**What to build:** A Person who finds the repository can decide in a minute whether browser-pact is for them, and install it. Tests keep the links and commands in the documents working.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] The first lines say what browser-pact is and who it is for
- [x] It covers: a picture, how control works, install, tested and untested platforms and browsers, what an Agent can and cannot do, privacy, updates, uninstall, known limitations and the MIT licence
- [x] It says why the extension is loaded by hand and why developer mode must stay on
- [x] It links to the specification instead of repeating the tool reference
- [x] Unit tests check required sections, relative links, and that every npm command named in a document exists
- [x] `INSTALL.md` says that developer mode must stay on

## Evidence

- `tests/unit/documents.test.ts` checks the sections, a picture, the link to the specification and the developer mode rule in `README.md` and `INSTALL.md`. For every Markdown file at the root and under `docs/` it checks relative links, heading anchors, npm commands and `node` script files. Two more tests feed it broken links and commands. Damaging the README and `INSTALL.md` on purpose made it fail.
- The commands to install, check and uninstall in the README were run on Linux in an empty home folder. Installing and uninstalling worked. Doctor failed only for the display, the browser and the extension, which that machine did not have. A full install in a browser is ticket 17.
- The picture `docs/images/agent-driving.png` (37 KB) is a page screenshot from the e2e harness: Chromium, a Space on the demo shop, `browser_click` on Add to cart.
- The first lines and the wording were reviewed by reading, not by a test.

To cover a new document, add a line to `required` in the test. Links and commands of a new Markdown file at the root or under `docs/` are checked without a change. For the site, add its HTML files to `documents`; `href` and `src` are already read.

## Decisions for the owner to review

- **The README covers what the CI matrix runs, not what the specification says about Debian.** The specification names Debian 13 arm64 as tested; CI runs Ubuntu 24.04. Alternative: list Debian too. Why: only CI results can be repeated. Undo: edit the table under "Platforms and browsers".
- **The picture shows the demo shop, not a page of the test site.** Both are local. Why: a shop is easier to understand. Undo: replace the file.
- **The README names the public repository address** in the clone command and the links to releases and issues. It is already in the updater's policy. Undo: remove those lines.
- **The README says that the Agent client sends page content to its AI model.** The spec asks only for the updater's requests. Why: a Person who reads "what leaves my machine" would otherwise be misled. Undo: remove the paragraph under "Privacy".
- **Node script files in commands are checked too**, not only npm commands. Undo: remove the `node` part of `brokenCommands`.

## Found on the way, not fixed here

- **The MCP server writes no log.** The PRD and the Technical specification promise `logs/mcp-<pid>.log` with time, Agent, tool, duration and outcome. `mcp/server.ts` has no such code and no test asks for it. The README does not mention this log.
- **The isolated profile is in another folder than specified.** `scripts/isolated-chrome.ts` uses `~/.browser-pact-isolated/<name>`; the Technical specification says `~/.browser-pact/isolated/<name>`. The README names no path.

Ticket 14 should add links to `SECURITY.md` and `CONTRIBUTING.md` under "Documents" in the README when those files exist.
