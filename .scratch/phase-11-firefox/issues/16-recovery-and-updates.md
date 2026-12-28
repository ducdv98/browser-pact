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
