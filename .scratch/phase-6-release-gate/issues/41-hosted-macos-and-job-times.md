# 41: The tests pass on hosted macOS, and every job ends well inside its limit

**What to build:** Every e2e file passes the first time on macOS, and no hosted job comes near its 20 minutes.

**Blocked by:** None

**Status:** resolved

**Where it comes from:** hosted run 51669434325 on 250cbe0. "Twice" means that the retry failed too.

- [x] `acceptance`, "a Person's clicks and keys stay off a frame that the page wrote itself ..." (macOS and macOS Brave, twice): no answer on the Broker's wire in time
- [x] `agent-benchmark`, "a crash fails, keeps a clean transcript and leaves no helper behind" (both, twice): "a process outside its family still holds its output", so processes of the Agent are left
- [x] `dock-click`, "one click works on each Dock button while the Agent types" (both): the action passed its deadline with 187 of 237 keys sent. Is typing slower on macOS than it has to be, and does a real Agent's long text meet the same deadline
- [x] `dock-click` took 350 s on Linux, and 512 s and 745 s on macOS. The same checks as often as now, in less time: no waiting that proves nothing, and files that can go to different machines
- [x] No job of a full run takes more than 13 minutes, retries aside: the longest of three full runs on c5c37ab took 11.9 (macOS Brave, 4/4, run 51862107612). Durations: `ci.yml` (parts per platform) and `LONG_FILES` in `scripts/e2e-shard.mjs`. At most five macOS jobs run at a time
- [x] A product defect has a test that fails without its fix; no test is skipped or loosened
- [x] The files above pass five times in a row on their hosted platform

## Measured

Probe 51674707378 (381920d plus a diagnostic file) and 51676724189 (with the fix), 78 characters with `slowly`:

| | Linux x64 openbox | macOS, before | macOS Brave, after |
| --- | --- | --- | --- |
| One key | 33 ms | 74 ms | 39 ms |
| `setTimeout(25)` in the extension worker | 25 ms | 67 ms | 48 ms |
| `setTimeout(25)` in Node | not noted | 27 ms | not noted |
| One key without the Agent | 1.1 ms | 1.3 ms | 1.4 ms |
| 30 pointer moves with 20 ms before each | 1.0 s | 2.2 to 2.6 s | 1.0 to 1.3 s |
| `browser_click` | 58 ms | 55 ms | not noted |

Each command to Chrome and each question to the page is as fast on macOS as on Linux (0.2 to 1.5 ms). All of the difference is timers: macOS lets those of a process without a visible page come late, and the worker's is one. So the gate was not slow, but each pause of an action was. The trial run was slower still, about 117 ms for a key.

## What was wrong

- **Product: the pauses of an action.** `OverlayChannel.wait` now takes the page's timer or the worker's, whichever comes first. Test: `acceptance`, "slow typing keeps its pace in a browser that runs the extension worker's timers late" (235 ms between keys without the fix, on Linux too).
- **Product: the deadline of a long text.** It was 10 s and 40 ms for each character, less than a key can take: at 57 ms, measured on a loaded Linux machine, any slow text over about 600 characters failed, and at 117 ms one over about 130. It now grows with the steps. Test: `input-deadline` (unit), "the deadline of an input grows with its steps ...".
- **Test: `acceptance`, the written frame.** The burst takes over 2 s on macOS, and the test's wire waited 2 s although the burst's own deadline is 8 s. It now waits 10 s. A move of the Person can also hold a burst for up to 1 s, by design.
- **Benchmark runner: the helper that left the Agent's group.** Linux finds it by its environment; macOS had no such sign. The runner now also looks for processes that work in the Agent's folder (`lsof`). `ps -E` found it too on the hosted machine, but only because System Integrity Protection is off there.

## Dock tests

Three files: `dock-click` (while the Agent types), `dock-click-pointer` (clicks, drags, scrolls) and `dock-mouse` (a mouse that rests or passes, and the gate). On macOS Brave 512 s became 142, 141 and 114 s. All tests and all numbers of repeats are as before. Shorter: the texts (52 or 78 characters for 78 to 234), and eight tests share two browsers. New: a click on Pause during typing must come while there are still keys to type, because a click after a short text would prove nothing.

## Job times

In run 51669434325 without the retries, the tests took about 1330 s on Linux and 2100 s on macOS; the check of G5 added 480 s to the first headless part. Now three parts on each Linux platform and for the stable Chrome, four on macOS and macOS Brave, and one job for the gates. Expected: about 9 minutes on Linux, 10 to 11 on macOS. Only a full hosted run can prove it.

**Seen on the way:** GitHub cancels a macOS job that got no machine within 15 minutes ("The job was not acquired by Runner of type hosted even after multiple attempts"). That is why macos 2/2 of the trial run and several jobs of the probes ended without a log. It is no failure of a test: run the job again. It can happen to each macOS job, so a full run with ten of them meets it more often than one with six.

## Final runs

On 830a9d0; later commits change only this ticket. Here: 746 unit tests without `check-g0`, and each of the five files once, all passed. Hosted, five rounds each without a retry, no failure:

| File | macOS | macOS Brave |
| --- | --- | --- |
| `acceptance`, `agent-benchmark` | 51679280421 | 51679280421 |
| `dock-click` | 51691998911 | 51679325001 |
| `dock-click-pointer` | 51692041317 | 51692041317 |
| `dock-mouse` | 51699037584 | 51694843308 |

Also passed here once, because they use the changed pauses: `human-input-race`, `iframes`, `input-deadline`, `written-page`, `pause`, `take-over`, `navigate-input`, `input-blocked`, `results`, `kept-page`, `dock-persistence`, `record`.

Not run: the remaining end-to-end files, `check-g0`, and the new workflow as a whole. The open box about job times needs a full hosted run.

## Decisions for the owner to review

- **Pauses use the page's timer too.** Alternative: no pause before a key, which changes how pages see slow typing. Undo: `OverlayChannel.wait`.
- **The deadline of `browser_type` and `browser_press`** is 10 s, 100 ms for each step and 40 ms for each character, at most 297 s, because the queue ends any command at 300 s. An action that hangs in the middle is noticed later than before. Alternative: a deadline that starts again with each step. Undo: `inputDeadlineMs`.
- **Four parts on macOS**, not three: three would take about 13 minutes. A pull request then has six macOS jobs, one more than run at a time, but the type check there takes 20 s. More jobs also mean more that can get no machine (see above).
- **The gates have their own job** (`E2E (gates, 1/1)`).
- **The list of long files counts even when a shorter time was measured**, because the last nightly run on main is older than many tests.

## Review

Codex has no credits. Both reviews (standards and spec) are self-reviews by the author. Most worth a second look: `OverlayChannel.wait` and `workingIn` in `bench/claude-code.ts`.
