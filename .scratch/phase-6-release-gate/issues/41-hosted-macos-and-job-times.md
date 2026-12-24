# 41: The tests pass on hosted macOS, and every job ends well inside its limit

**What to build:** Every e2e file passes the first time on macOS, and no hosted job comes near its 20 minutes.

**Blocked by:** None

**Status:** ready-for-agent

**Where it comes from:** hosted run 51669434325 on 250cbe0. "Twice" means that the retry failed too.

- [ ] `acceptance`, "a Person's clicks and keys stay off a frame that the page wrote itself ..." (macOS and macOS Brave, twice): no answer on the Broker's wire in time
- [ ] `agent-benchmark`, "a crash fails, keeps a clean transcript and leaves no helper behind" (both, twice): "a process outside its family still holds its output", so processes of the Agent are left
- [ ] `dock-click`, "one click works on each Dock button while the Agent types" (both): the action passed its deadline with 187 of 237 keys sent. Is typing slower on macOS than it has to be, and does a real Agent's long text meet the same deadline
- [ ] `dock-click` took 350 s on Linux, and 512 s and 745 s on macOS. The same checks as often as now, in less time: no waiting that proves nothing, and files that can go to different machines
- [ ] No job of a full run takes more than 13 minutes, retries aside. Durations: `ci.yml` (parts per platform) and `LONG_FILES` in `scripts/e2e-shard.mjs`. At most five macOS jobs run at a time
- [ ] A product defect has a test that fails without its fix; no test is skipped or loosened
- [ ] The files above pass five times in a row on their hosted platform
