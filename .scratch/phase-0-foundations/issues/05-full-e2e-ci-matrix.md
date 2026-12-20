# 05: Full e2e CI matrix, sharding and flaky reporting

**What to build:** CI runs the e2e suite on every platform in the matrix from the Architecture design. Every pull request runs e2e on Linux x86_64 headless, Xvfb + openbox and GNOME Wayland (headless mutter), each in 3 shards, plus one macOS job (14 jobs with typecheck and unit). The full tier (nightly, manual dispatch, `full-ci` label) adds Linux arm64, bare Xvfb, and Brave on Linux and macOS. Shards are split by measured duration; a failing e2e file is retried once and a retried pass is reported as flaky.

Parent spec: `.scratch/phase-0-foundations/spec.md` (section "CI").

**Blocked by:** 04

**Status:** ready-for-agent

- [ ] The pull-request tier has the 14 jobs from the Architecture design, all green with the smoke e2e file
- [ ] The full tier runs on nightly, manual dispatch and the `full-ci` label, with arm64, bare Xvfb and Brave on Linux and macOS, all green
- [ ] CI installs the pinned Chrome version (and Brave stable on the full tier) and Node 24.15+
- [ ] A nightly job also runs the suite on current Chrome stable
- [ ] The shard helper splits files by measured duration, falling back to an even split by file count without timings; unit tests cover both
- [ ] The run helper runs each e2e file on its own, retries a failing file once, and reports a retried pass as flaky in a warning and the job summary; unit tests cover it
- [ ] Unit tests are never retried
- [ ] Logs of failed e2e files are uploaded as CI artifacts
- [ ] A test that cannot run on a platform is skipped there with a stated reason
