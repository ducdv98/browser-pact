# 15: Browser-connection-loss cleanup

**What to build:** Before the Broker link opens after a restart, old debugger attachments are detached and lifecycle events during recovery are queued and replayed. On connection loss the engine drops refs, captured state and interception rules; the recording-finalise, pending-start cancel and report-freeze hooks exist for Phase 4 to fill.

**Blocked by:** 03

**Status:** resolved

- [x] No stale breakpoints, interception, emulation or input gate after restart
- [x] Queued events replayed before the link opens
- [x] Engine state dropped on connection loss
- [x] A recovery failure never keeps the link closed
