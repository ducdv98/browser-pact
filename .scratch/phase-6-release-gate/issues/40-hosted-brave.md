# 40: The tests pass on hosted Brave

**What to build:** Every e2e file passes the first time in Brave on Linux and macOS. Each cause is found and fixed in the product, or in the test when the test is wrong.

**Blocked by:** None

**Status:** ready-for-agent

**Where it comes from:** hosted run 51669434325 on 250cbe0. "Twice" means that the retry failed too.

- [ ] `agent-field`, two tests, Linux and macOS, twice: a cleared field shows dots, 244 pixels instead of 0. Brave changes what a page reads from a canvas; `screenshot-settle` had the same cause and reads on the extension page
- [ ] `input-deadline`, "a page that answers only after the deadline gets its shield back" (Linux, twice): a success, then `INPUT_INTERRUPTED`, instead of `TIMEOUT`
- [ ] `dock-click`, "a mouse on the Dock does not stop the Agent ..." (Linux, passed on retry): the text was undefined at line 381
- [ ] `results`, "a click on a link that opens another program ..." (Linux): `INPUT_BLOCKED`, a dialog is probably open
- [ ] `results`, "a frame that goes away ..." (Linux): `ELEMENT_AMBIGUOUS`, `#noop` matched two elements
- [ ] `kept-page`, "the Agent works and the Person's input stays out ..." (macOS, twice): `PAGE_NAVIGATED` on a page that came back from the browser's memory
- [ ] A product defect has a test that fails without its fix; no test is skipped or loosened
- [ ] The files above pass five times in a row on their hosted platform
