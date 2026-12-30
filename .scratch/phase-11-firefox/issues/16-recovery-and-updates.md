# 16: Restarts, recovery and updates

Status: ready-for-agent
Category: enhancement
Blocked by: 10
Spec: [../spec.md](../spec.md)

## What to build

The failures in the spec: Firefox closed, holder lost, broker restart, extension reload, and an auto-update. Saved Spaces and reclaim work as in Chrome. A release includes the Firefox extension and the holder.

## Acceptance

- A broker restart and an update leave Firefox running and Agents able to continue.
- With the holder gone, commands are refused and the Person is told to restart Firefox.
- After a Firefox restart, Saved Spaces can be restored and reclaimed by the rules Chrome follows.

## Comments

**2026-12-28, from ticket 06.** Firefox checkpoints use `storage.session`. Content scripts cannot read it, and Firefox clears it on restart. Saved Spaces need a persistent store that content scripts cannot access.

**2026-12-29, from ticket 14.** After the Session holder is killed, an Agent's next tool call makes the Broker try to start Firefox again. In the test this changed the selected tab of the running Firefox to what looked like a new start page, which can move the Person away from the restart notice on the Space tab. The Broker should not start Firefox while the old one still runs.

**2026-12-30, from ticket 15.** If a page navigates while a frame is still loading, Firefox can send no end event for that frame's request. It stays pending, so `browser_wait` with `networkIdleMs` times out. No test covers it.
