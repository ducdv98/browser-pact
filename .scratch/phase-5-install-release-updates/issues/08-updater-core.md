# 08: Updater: check, offer, download, verify, unpack

**What to build:** The Broker that owns the socket, on a release layout and a supported Node, checks our releases 30 s after start and daily, applies the offer rules (newer, not older than seen, not draft, prerelease or bad, both assets, 6 hours old), downloads into memory under host, redirect and size limits, verifies, and unpacks under the update lock into `versions/X.Y.Z`. `autoUpdate: false` turns it off. Failures are logged and retried next day.

**Blocked by:** 04

**Status:** done

- [x] Fake GitHub and fake verifier tests cover each offer rule, host and redirect rule, size limit and verification failure
- [x] Unpack is atomic: no half-version is left on a crash
- [x] Only fixed User-Agent and Accept headers are sent
- [x] `updater`, `update-*` unit tests for this part pass
