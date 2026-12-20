# 05: Reclaim and Assign

**What to build:** After a restart `space_claim` succeeds only when agent key and proof both match the reclaim record; any other process, even with the same name or a copied public key, gets `NOT_OWNER`. Reconnecting never claims automatically. Take over, pause and stop leave no reclaim record; control or hand-off keeps one with the owner's proof. Assign replaces the record with the chosen connection's proof; a Broker that sends no proofs gives `UNAUTHORIZED` with the fixed message. A dormant Space reopens when its original process reconnects with a matching proof. Chrome-reopened windows are never matched by URL.

**Blocked by:** 03, 04

**Status:** ready-for-agent

- [ ] Matching key and proof reclaims; mismatch gets `NOT_OWNER`
- [ ] No automatic claim on reconnect
- [ ] Reclaim kept or cleared per control state at save
- [ ] Assign replaces the record; old Broker gives the specified error
- [ ] `recovery-*` units and the reclaim-proof part of `restore-spaces` pass
