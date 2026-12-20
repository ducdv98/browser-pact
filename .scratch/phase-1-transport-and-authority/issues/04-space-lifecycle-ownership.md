# 04: Space lifecycle and ownership

**What to build:** An Agent can manage its Spaces and hand them to and from the Person: close, switch, rename, claim, release, hand off, resume, wait for control, set status and mark an error. Every command is checked for ownership and control state at the head of the Space's queue, and one Agent can never touch another's Space.

Parent spec: `.scratch/phase-1-transport-and-authority/spec.md`.

**Blocked by:** 03

**Status:** done

- [x] E2E files `isolation` and `close-space` pass
- [x] Closing a Space with a Person-opened tab releases it and keeps that tab
- [x] Person closing the last Agent tab ends the Space with `SPACE_CLOSED`
- [x] CDP events go only to the connected, proof-matched owner
- [x] Gate messages and codes match the Technical specification
