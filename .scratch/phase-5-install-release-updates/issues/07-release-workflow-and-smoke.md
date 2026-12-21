# 07: Release workflow, smoke-release and release-smoke e2e

**What to build:** A four-job tag workflow (build, attest, verify, publish) with the specified permissions, ancestor-of-main check, install without scripts and pinned signing action; a smoke script that unpacks a release, registers its Broker for a throwaway profile, loads its extension in headless Chrome and waits for `ready` with layout `release`; the `release-smoke` e2e does the same through the installer.

**Blocked by:** 03, 04, 05

**Status:** done

- [x] Workflow-file unit tests assert jobs, permissions, pinned actions and ordering
- [x] Smoke script and `release-smoke` pass on a built release
- [x] Publish job is the only one with contents write
