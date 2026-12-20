# 03: Checkpoint model, epoch and recovery decision

**What to build:** Replace the minimal checkpoint with the full model: epoch in session storage, `nextSpaceId`, nullable `windowId`, reclaim record, `dormantSince`, masked `http(s)`/`about:blank` URLs only, no titles or page data, trusted-contexts-only access, entry-by-entry validation. Add a pure recovery decision (adopt, dormant, drop) from saved Spaces, live windows and tabs, and the two epochs. A service worker restart or extension reload recovers Spaces as `USER_CONTROL(released)` with the Shield off.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] Checkpoint validation drops malformed Spaces and tabs only
- [ ] Unsafe schemes saved as `about:blank`; credential parameters masked
- [ ] Decision function covers same epoch, extension reload (window and tab ids and masked URLs match) and new epoch
- [ ] Recovered Spaces start released with the Shield off; a recovery failure never keeps the Broker link closed
- [ ] `space-recovery` unit and the service-worker-restart part of `restore-spaces` pass
