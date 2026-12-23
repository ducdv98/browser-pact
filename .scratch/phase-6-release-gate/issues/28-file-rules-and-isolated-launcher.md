# 28: File rules hold for links and folders, and the isolated launcher ends

**What to build:** The Technical specification's rules for host files hold in the cases that ticket 06 found open, and the isolated launcher does not stay open after it gave up.

**Blocked by:** None

**Status:** ready-for-agent

**What is known:** Found by ticket 06.

- [ ] A write does not follow a link whose target does not exist yet, nor one with a missing folder below it. With `overwrite`, a trace saved to a link to a file in `~/.ssh` created that file (confirmed in the browser)
- [ ] Raw `DOM.setFileInputFiles` refuses a folder that contains the home or state folder. The command was accepted; whether a page can read files that way was not shown
- [ ] `scripts/isolated-chrome.mjs` ends its browser and itself after "The Broker did not report the extension within 30 seconds"
- [ ] Each fix starts with a failing test
