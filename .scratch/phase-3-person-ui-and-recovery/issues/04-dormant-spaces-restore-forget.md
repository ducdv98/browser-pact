# 04: Dormant Spaces, Restore, Forget and 7-day expiry

**What to build:** A new Chrome run turns every saved Space into a Saved Space with no window. Restore opens a new window with tab order, active tab, name, `openedBy` and `managed` kept; refused pages open blank. Forget removes at once; dormant Spaces expire after 7 days (checked on startup and by alarm).

**Blocked by:** 03

**Status:** resolved

- [x] No window opens for dormant Spaces after a Chrome restart
- [x] Restore keeps order, active tab, name and tab metadata
- [x] Refused pages restore blank without blocking other tabs
- [x] Forget and 7-day expiry remove the Space
- [ ] Dormant-expiry unit and the Chrome-restart part of `restore-spaces` pass

The dormant-expiry unit passes. A real Chrome restart verified Restore and Forget through the background API. The Saved Space rows and clicks in `restore-spaces` await the Overview wiring in ticket 12.
