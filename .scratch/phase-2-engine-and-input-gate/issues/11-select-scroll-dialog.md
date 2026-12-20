# 11: browser_select, browser_scroll and browser_dialog

**What to build:** Native `<select>` by value or label with input and change events and the specified non-select message; real wheel scroll that returns when scrolling stops; dialogs recorded per tab and answered by a command that bypasses the queue.

**Blocked by:** 03, 04

**Status:** ready-for-agent

- [ ] Select, scroll and dialog work on the test site
- [ ] A dialog never wedges a Space with queued commands
- [ ] Scroll returns on stopped position, not a fixed delay
