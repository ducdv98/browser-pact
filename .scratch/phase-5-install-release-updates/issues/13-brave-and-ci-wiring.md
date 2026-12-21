# 13: Brave and G5 CI wiring

**What to build:** Brave treated as first-class in install, doctor and isolated mode; the full CI tier adds Brave on Linux and macOS; the release-tag workflow and `check:g5` are wired into CI; the Broker names the browser that started it.

**Blocked by:** 06, 07, 12

**Status:** done

- [x] `check:g5` runs in CI with G1 to G4
- [x] Full tier includes Brave jobs
- [x] Doctor and Overview name the right browser
