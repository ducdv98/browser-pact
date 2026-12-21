# 08: browser_record start, stop, status

**What to build:** Screencast of a tab into an owner-only recording folder: JPEG frames only when the page changes (at most 10 fps, 1920×1200) and a timeline of frame times, actions with points, and a same-tab report's steps and requests. `live` and `maxMinutes` (default 5, max 15), 400 MB auto-stop, 7-day retention, `stop` returns the id, `status` shows frames and size, and start after stop on the same tab works.

**Blocked by:** 07

**Status:** resolved

- [ ] Start, status and stop work on a real tab
- [ ] Auto-stop limits and retention cleanup work
- [ ] Restart on the same tab, including after navigation or debugger re-attach, gives a valid new recording
- [ ] `recorder` unit tests and `record-start-restart` e2e pass
