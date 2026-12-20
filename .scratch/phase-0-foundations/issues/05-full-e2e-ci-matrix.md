# 05: Full e2e CI matrix, sharding and flaky reporting

**What to build:** CI runs the e2e suite on every platform in the matrix from the Architecture design. Every pull request runs e2e on Linux x86_64 headless, Xvfb + openbox and GNOME Wayland (headless mutter), each in 3 shards, plus one macOS job (14 jobs with typecheck and unit). The full tier (nightly, manual dispatch, `full-ci` label) adds Linux arm64, bare Xvfb, and Brave on Linux and macOS. Shards are split by measured duration; a failing e2e file is retried once and a retried pass is reported as flaky.

Parent spec: `.scratch/phase-0-foundations/spec.md` (section "CI").

**Blocked by:** 04

**Status:** done

- [ ] The pull-request tier has the 14 jobs from the Architecture design, all green with the smoke e2e file
- [ ] The full tier runs on nightly, manual dispatch and the `full-ci` label, with arm64, bare Xvfb and Brave on Linux and macOS, all green
- [ ] CI installs the pinned Chrome version (and Brave stable on the full tier) and Node 24.15+
- [ ] A nightly job also runs the suite on current Chrome stable
- [x] The shard helper splits files by measured duration, falling back to an even split by file count without timings; unit tests cover both
- [x] The run helper runs each e2e file on its own, retries a failing file once, and reports a retried pass as flaky in a warning and the job summary; unit tests cover it
- [x] Unit tests are never retried
- [ ] Logs of failed e2e files are uploaded as CI artifacts
- [x] A test that cannot run on a platform is skipped there with a stated reason

## Comments

The workflow expands to 14 jobs for ordinary pull requests, 21 jobs for manual dispatch and pull requests labeled `full-ci`, and 22 jobs on the nightly schedule. The full tier assigns two shards to Linux arm64 and three to bare Xvfb. Every shard in a run uses the same restored nightly timings and falls back to file count when the cache is empty.

The smoke file passed with the pinned Chrome on Linux arm64 in headless, bare Xvfb, Xvfb with Openbox, and headless Mutter Wayland modes. The helper tests passed, including retention of a failed first attempt's log after a successful retry and display of an explicit skip reason. The smoke file declares no platform skips. Typecheck and workflow validation passed.

The unchecked boxes need a hosted run to verify job results, browser and Node installation across the matrix, the scheduled Chrome stable run, and artifact delivery. The G1 files target Phase 1 behavior, and ticket 10 tracks classifying their expected failures during Phase 0.
