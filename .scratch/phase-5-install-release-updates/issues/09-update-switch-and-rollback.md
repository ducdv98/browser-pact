# 09: Prepare, switch, watchdog and recovery

**What to build:** After unpack the updater waits until no Agent holds a Space and nothing is in flight, asks the extension to `prepare` (backoff 5 min, 30 min, next day on refusal), writes the switch record durably, starts the watchdog, replaces the extension folder and `current`, and sends `reload` (declinable). The new Broker confirms when the same-version extension connects; otherwise the watchdog rolls back after 60 s (max 180). Two failures mark a version bad. Launcher-time recovery undoes a switch whose watchdog died. Previous version kept, older removed.

**Blocked by:** 05, 08

**Status:** done

- [x] Hand-installed meanwhile drops the update
- [x] Declined reload puts the old version back at once
- [x] Rollback, bad marking and recovery proven with a fake extension
- [x] `prepare` and update unit tests pass
