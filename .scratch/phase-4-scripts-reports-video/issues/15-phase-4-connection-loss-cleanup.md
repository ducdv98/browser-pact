# 15: Phase 4 connection-loss cleanup

**What to build:** When the browser connection is lost: running scripts are killed, recordings stopped and finalised, pending starts cancelled, reports frozen and panel data dropped, so nothing refers to a dead browser. Extends the Phase 3 cleanup.

**Blocked by:** 04, 06, 08, 14

**Status:** resolved

- [ ] Each Phase 4 state is cleaned on connection loss, verified by e2e
- [ ] Finalised recording is valid and exportable
- [ ] A pending recording start does not fire after reconnect
