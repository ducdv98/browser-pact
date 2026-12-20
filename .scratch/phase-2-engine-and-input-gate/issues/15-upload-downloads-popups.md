# 15: Upload, downloads and popups

**What to build:** `browser_upload` to a file input or chooser-opening element with paths checked by the host file rules; `browser_downloads` list, wait and save through guarded paths; popups join the Space; a tab that closed itself after a download says so.

**Blocked by:** 03, 04

**Status:** ready-for-agent

- [ ] `files` e2e passes
- [ ] Upload and save refuse paths the host file rules forbid
- [ ] Popups opened by an action appear in `popups` and in the Space
