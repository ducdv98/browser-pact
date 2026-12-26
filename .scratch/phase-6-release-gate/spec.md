# Phase 6: 1.0 gate

Status: ready-for-agent

Covers Roadmap Phase 6 and gate G6. Source of truth for behaviour: the PRD, Technical specification and Architecture design, which stay frozen for 1.0.

## Problem Statement

browser-pact has every 1.0 feature, but nobody can yet say that it is ready to hand to a Person. Phases 2 to 5 were closed on local evidence, mostly from one arm64 Chromium machine; the hosted CI matrix ran for the first time on 2026-12-22 (run 50973245542). macOS, Google Chrome, Brave and a real GNOME Wayland session were unproven until then, and some review findings from Phase 2 have no recorded resolution.

The performance promises in the PRD have never been measured, because the benchmark does not exist. The seven manual scripts to be run before a release do not exist either. A Person who finds the repository sees an empty README, no way to report a security problem, no contribution rules and no product site. Nobody has shown that a coding Agent can follow `INSTALL.md` on a fresh machine and end with a passing doctor. And nothing joins these facts together: there is no single command or record that says which acceptance items hold, for which commit.

## Solution

Phase 6 adds no product features. It proves the 1.0 build, fixes what the proof breaks, writes what a Person needs to decide to use it, and ends at gate G6:

- **Hosted matrix green:** the full CI matrix passes on one commit, including Brave on macOS, and the open items from Phases 2 to 5 are fixed or explicitly decided.
- **Benchmark:** a local quiz site, a scripted 10-round run that measures each latency target, and a real-Agent run that must complete all 10 checkpoints.
- **Manual scripts:** seven scripts, run by hand on macOS before a release, that set up a scene, tell the operator what to look for and record the verdict.
- **Documents:** README, SECURITY and CONTRIBUTING, and an `INSTALL.md` proven on fresh machines.
- **Product site:** a small static site that explains browser-pact to a Person.
- **Gate check:** `check:g6` reads recorded evidence for every item of the PRD acceptance checklist and reports pass, fail, missing or stale for the commit under test.
- **Release candidate:** a release built, attested and published by the real workflow, which installs and updates.

G6 holds when `check:g6` passes for the release candidate's commit: every item of the PRD acceptance checklist has passing evidence for that commit, and the release candidate is published.

## User Stories

### Hosted CI and open findings

1. As a maintainer, I want the full CI matrix to pass on one commit, so that "it works" means every supported platform and not one machine.
2. As a maintainer, I want macOS results for unit and e2e tests, so that the platform most People use is proven.
3. As a maintainer, I want Brave results on Linux and macOS, so that the claim "Brave is tested" is true.
4. As a maintainer, I want GNOME Wayland results from headless mutter, so that window and focus behaviour is covered there.
5. As a maintainer, I want every hosted failure traced to a cause and fixed in the product, or in the harness when the harness is wrong, so that green is honest.
6. As a maintainer, I want no test skipped, deleted or loosened to get green, so that the 1.0 suite is a clean baseline.
7. As a maintainer, I want each file that passes only on retry to get an issue, so that flaky tests are not hidden by the retry.
8. As a maintainer, I want CI jobs to finish well inside their time limit, so that a slow runner is not reported as a product failure.
9. As a maintainer, I want each Phase 2 follow-up item checked against the current code, so that I know whether it was fixed, is still open or no longer applies.
10. As a Person, I want input permits revoked and pages restored even when a page's acknowledgement timed out, so that my input is never left blocked.
11. As an Agent, I want a timeout after part of my input went out reported as `INPUT_INTERRUPTED`, so that I check the page before retrying.
12. As an Agent, I want `waitForText` to measure text that appeared because of my action, so that old text on the page is not taken for success.
13. As an Agent, I want focus rechecked after a field is cleared and before text goes in, so that text never lands in another field.
14. As a maintainer, I want the full-page screenshot size question settled against the Technical specification, so that code, test and specification agree.
15. As a maintainer, I want the GNOME focus guard tried in a real GNOME Wayland session, so that a behaviour that headless mutter may not show is seen once.
16. As a maintainer, I want the PRD's test file counts reconciled with the suite, so that the acceptance item can be judged literally.

### Benchmark

17. As a maintainer, I want one command to run the scripted benchmark, so that measuring takes no preparation.
18. As a maintainer, I want the benchmark to use a local quiz site, so that the network does not affect the results.
19. As a maintainer, I want the overhead per tool call measured, so that I can check the target of 0.75 ms.
20. As a maintainer, I want click, navigating click, wait, snapshot, type and screenshot each measured, so that a regression points to one operation.
21. As a maintainer, I want the median time of the scripted 10-round task, so that I can compare it with 2.3 s.
22. As a maintainer, I want warm-up rounds left out and the number of samples reported, so that a figure can be trusted.
23. As a maintainer, I want median and spread reported, so that noise is visible.
24. As a maintainer, I want results written as JSON with the commit, browser version, Node version, operating system and machine type, so that two results can be compared fairly.
25. As a maintainer, I want the benchmark to fail when a measure is more than 20% slower than its target, so that the acceptance rule is applied by code.
26. As a maintainer, I want results from other machines marked as not valid for the gate, so that a fast laptop cannot close it.
27. As a maintainer, I want the benchmark to run on one fixed CI runner type, so that every gate measurement is made in the same place.
28. As a maintainer, I want a real Claude Agent to do the quiz through the MCP server, so that the tools are proven usable by a model and not only by a script.
29. As a maintainer, I want the quiz site to decide which checkpoints were passed, so that the Agent's own claim does not count.
30. As a maintainer, I want the real-Agent run to start only when I ask for it, so that a pull request never spends model credit.
31. As a maintainer, I want a limit on time and cost for the real-Agent run, so that a stuck Agent stops.
32. As a maintainer, I want the model, wall time, turns and cost recorded, so that later runs can be compared.
33. As a maintainer, I want the Agent's transcript kept locally when a run fails, so that I can see why.

### Manual scripts

34. As a maintainer, I want each manual script to set up its own scene, so that I only look and judge.
35. As a maintainer, I want each script to print what I should see, so that two operators judge the same thing.
36. As a maintainer, I want my verdict recorded with the commit, date and platform, so that the gate can use it.
37. As a maintainer, I want to check the Overlay visuals in both themes and with reduced motion, so that looks are judged by eye once per release.
38. As a maintainer, I want to check the Dock and Overview by keyboard only, so that the accessibility requirement is tried by a Person.
39. As a maintainer, I want to try Take over, Give back and Hand-off with a real mouse and keyboard, so that the main promise is felt and not only simulated.
40. As a maintainer, I want to run a real Claude Code session against an installed release, so that the whole path a Person uses is tried.
41. As a maintainer, I want a script that records the demo video using the demo shop, so that the video can be made again after a visual change.
42. As a maintainer, I want to view the product site at desktop and phone width, so that it is presentable.
43. As a maintainer, I want manual scripts kept out of the automated suite, so that CI never waits for a person.

### Documents

44. As a Person, I want the README to say in its first lines what browser-pact is and who it is for, so that I can decide quickly.
45. As a Person, I want the README to show how to install it, so that I can start without reading the specification.
46. As a Person, I want to know that I must load the extension by hand in developer mode, and why, so that the step does not surprise me.
47. As a Person, I want to know that developer mode must stay on, so that an update does not disable the extension.
48. As a Person, I want the README to explain what an Agent can and cannot do in my browser, so that I can judge the risk of using my own logins.
49. As a Person, I want supported platforms and browsers listed, with "tested" and "untested" kept apart, so that I know what to expect.
50. As a Person, I want the known limitations listed, so that I do not find them by accident.
51. As a Person, I want to know what leaves my machine, so that I can check the privacy claim: only the updater's GitHub requests.
52. As a Person, I want to know how to turn off automatic updates and how to uninstall, so that I stay in control.
53. As a security researcher, I want a private way to report a vulnerability, so that I need not open a public issue.
54. As a security researcher, I want the threat model and its limits stated, so that I know what counts as a vulnerability.
55. As a Person, I want to know which versions get security fixes, so that I know when to update.
56. As a Person, I want instructions to verify a release's provenance myself, so that I need not trust the updater.
57. As a contributor, I want to know how to build, test and run one e2e file, so that I can make a first change.
58. As a contributor, I want the project's rules stated (tests first, no loosened tests, no new features before 1.0), so that my change is not refused for a reason I could have known.
59. As a contributor, I want to know the licence, so that I know the terms for using and contributing code.
60. As a reader, I want links and commands in the documents to work, so that I can trust the rest.

### Fresh-machine install

61. As a Person, I want a coding Agent to set up browser-pact on a fresh macOS machine from `INSTALL.md` alone, so that I only do the one manual step.
62. As a Person, I want the same on a fresh Ubuntu machine, so that Linux is equally supported.
63. As a maintainer, I want doctor's output from each fresh machine recorded, so that the acceptance item has evidence.
64. As a maintainer, I want every place where the Agent had to guess fixed in `INSTALL.md`, so that the next run needs no guessing.

### Product site

65. As a Person, I want one page that shows what browser-pact does, so that I understand it before installing.
66. As a Person, I want to see the Take over behaviour in a picture or video, so that I believe I stay in control.
67. As a Person, I want links to install, source, security policy and releases, so that I can go on from there.
68. As a Person, I want the site to work on a phone, with a keyboard and in light and dark themes, so that I can read it anywhere.
69. As a Person, I want the site to load nothing from third parties and to have no analytics, so that it matches the product's privacy promise.
70. As a maintainer, I want the site to be static files with no framework, so that it needs no upkeep.

### Gate and release candidate

71. As a maintainer, I want `check:g6` to list every PRD acceptance item with its verdict, so that I see at once what is left.
72. As a maintainer, I want evidence from another commit reported as stale, so that an old pass cannot close the gate.
73. As a maintainer, I want missing evidence to fail the gate, so that an item is never assumed.
74. As a maintainer, I want each verdict to name its evidence, such as a CI run or result file, so that I can check it.
75. As a maintainer, I want the input-isolation measure in the evidence with its counts, so that "0 of 10,000+ clicks landed" is a recorded number.
76. As a maintainer, I want the release candidate published by the same workflow that will publish 1.0, so that the 1.0 release has no untried step.
77. As a Person in the beta, I want the release candidate to update itself to 1.0, so that I need not install again.
78. As a maintainer, I want an update from the previous release to the candidate and a rollback of a broken one shown again, so that the evidence covers the code that ships.
79. As a maintainer, I want nothing published without my approval, so that a public release is always my decision.

## Implementation Decisions

- **Scope rule.** Phase 6 changes product code only to fix a defect found by a gate test, a review finding, the benchmark or a manual script. Each fix comes with a test. New ideas go to the post-1.0 list.
- **Hosted matrix first.** The result of the first full CI run is triaged before other product work, because a failure there can reopen an earlier phase. When the matrix is green on one commit, the hosted status of G2 to G5 is recorded in those phases' specs.
- **Phase 2 follow-ups.** Every item under "Follow-up items" in the Phase 2 spec is checked against current code and given one verdict: fixed (with the test that proves it), still open (with a ticket in this phase), or not applicable (with the reason). None may stay without a verdict at G6.
- **Benchmark module.** Three parts: the quiz site, a scripted runner and a real-Agent runner. The quiz site is a dependency-free local server in the style of the test site and demo shop. It serves a 10-round quiz, records on the server which checkpoints were reached, and exposes that record to the runner. Both runners read the same record.
- **Scripted runner.** Drives the real MCP server as an MCP client through the existing e2e harness. It times calls from the client side, discards warm-up samples and reports the median, spread and sample count for each measure. "Overhead per call" is the time of a call that does no browser work beyond the round trip to the extension.
- **Targets.** One table holds the targets from the Technical specification. A range counts as its upper bound; the limit is the target plus 20%. Being faster is never a failure. The overhead target is 0.75 ms, so its limit is 0.9 ms.
- **Benchmark machine.** The GitHub-hosted `ubuntu-24.04` x86_64 runner, headless, with the pinned Chrome version, started by manual dispatch. The runner records its machine type, and the gate accepts results only from this type. One passing run on the release commit is enough. Repeated runs do not have to agree: `benchmark:compare` only informs. The owner set the present targets on 2026-12-26 from nine runs on this machine (ticket 44).
- **Real-Agent runner.** Starts Claude Code non-interactively with only the browser-pact MCP server and a fixed prompt. Model: the current Sonnet model, with its exact ID recorded. It needs a model credential, so it runs by hand or by manual dispatch, never on pull requests or nightly. It has a hard wall-time and cost limit. The verdict comes from the quiz site's record: 10 of 10 checkpoints. Wall time is compared with the 41 to 56 s target under the same 20% rule.
- **Result files.** Benchmark, manual-script, fresh-machine and release-rehearsal results share one small JSON evidence format: item, verdict, commit, date, platform, browser version, measurements and a pointer to the source. Evidence holds no user names, home paths, tokens or page data. Evidence used for the gate is committed; raw logs and transcripts are not.
- **Manual scripts.** Seven scripts ending in `.manual.ts`, all built on the existing e2e harness in headed mode, except the Claude Code session, which uses an installed release in an isolated Chrome. The specification names the areas (demo video, visual check, Claude Code session, site) but not all seven files, so this spec fixes them as: Overlay visuals; Overview and Dock with keyboard and themes; Take over and Hand-off with real input; side panel, report and recording on the demo shop; Claude Code session; demo video; product site. Each prints its expectations, asks for a verdict per point and writes evidence.
- **Gate check.** `check:g6` extends the existing gate checker with the acceptance items. Items proven by CI are read from the hosted run for the commit; the others from evidence files. The core is a pure function from items, evidence and commit to verdicts; fetching the CI result is a thin outer layer. An item passes only with passing evidence for the same commit. A later commit that changes only evidence, documents or the site does not make product evidence stale; a change to any shipped or test code does.
- **Test file counts.** The PRD and Architecture design now say 50 unit and 35 e2e files, the size of the suite on 2026-12-22 (corrected with the owner's approval; they said 57 and 29). The Technical specification's list of tested areas is still mapped to test files, and any area without a test gets one. When this phase adds test files, the two numbers are updated in the same change. The gate requires every file in the suite to pass.
- **README** covers: what it is, a picture, how control works, install, supported platforms, what an Agent can and cannot do, privacy, updates, uninstall, known limitations, links. It repeats no tool reference; it links to the specification.
- **SECURITY** covers: private reporting through GitHub's private vulnerability reporting, supported versions, the threat model in short, what is out of scope, and how to verify provenance. No personal email address is published.
- **CONTRIBUTING** covers: requirements, build, unit and e2e commands, running e2e files one at a time, the pinned Chrome, test rules, gates and the feature freeze.
- **INSTALL.md** is changed only where a fresh-machine run shows a gap, and gains the rule that developer mode must stay on.
- **Licence.** MIT, chosen by the owner on 2026-12-22. The licence file and package metadata are in place; README and CONTRIBUTING name it, and the release tarball includes the licence file.
- **Product site.** Static HTML and CSS with minimal script, no framework, no build step, no third-party requests and no analytics. Hosting: GitHub Pages from this repository. Publishing it needs the owner's approval.
- **Release candidate version.** Releases use plain `vX.Y.Z` tags: the updater refuses prereleases and any tag with a suffix, and the build requires the tag to equal the shared version. The candidate is therefore `v0.9.0`, a normal release, so that beta installs update to `v1.0.0` without a special path. A fixed candidate becomes `v0.9.1`, and so on.
- **Publishing.** Pushing a release tag, enabling Pages and changing repository settings are public actions. Each needs the owner's explicit approval at the time.

## Testing Decisions

- A good test here checks what a Person or maintainer can observe: a verdict, an exit status, a result file or a page. It does not check private functions, and it does not assert exact timings outside the benchmark.
- **Existing seam: the e2e harness.** The benchmark and manual scripts start the real Broker, MCP server and browser through it. There is no second launcher. Prior art: every e2e file, and the harness smoke test.
- **Existing seam: CI.** The hosted matrix is the proof for platform items. Prior art: the workflow, the shard planner and their unit tests.
- **New seam: `check:g6`.** The single new seam, agreed with the owner on 2026-12-22. Tests run it with fixture evidence and cover: all items passing; a missing item; a failing item; evidence from another commit; evidence from the wrong machine type; malformed evidence; a measure at the limit and just over it; an unreadable CI result, which counts as missing and never as a pass. Prior art: the unit tests of the existing gate checker and the tool-schema check.
- **Benchmark tests.** Unit tests cover the statistics, the target comparison and the quiz site's checkpoint record, including out-of-order and repeated answers. One short scripted run with few rounds checks that the runner completes and writes valid evidence. It does not judge speed.
- **Document and site checks.** Run as part of the gate's unit tests: required files and sections exist, relative links resolve, npm commands named in the documents exist, and the site makes no third-party requests. Wording is reviewed by a Person.
- **Defect fixes.** Each fix starts with a failing test at the highest existing seam that shows the defect, normally an e2e file.
- **Input isolation.** The acceptance e2e test stays the proof. The gate needs its counts: more than 10,000 Person clicks sent and none landed during the 120-event burst, and all 60 Agent keystrokes landed. If the test does not report or reach these numbers, that is a gap to fix.
- **Needs a Person or a real environment:** the seven manual scripts, both fresh-machine installs, the GNOME Wayland session, the real-Agent run, and the release candidate with its update and rollback. Each leaves evidence that `check:g6` reads.
- No test is skipped, deleted or loosened to get green. A test that cannot run on a platform is skipped there with a stated reason.

## Out of Scope

- New product features, new tools, and changes to the frozen behaviour in the PRD and Technical specification.
- The private beta, beta support and release 1.0 itself (Phase 7).
- Windows, Firefox and Safari; testing Edge and Chromium beyond "supported, untested".
- Chrome Web Store publication; the extension stays an unpacked install.
- Comparing browser-pact's performance with other products.
- Changing performance targets to fit measured results without a decision of the owner (made once, in ticket 44).
- Telemetry or site analytics of any kind.
- Translating the documents or the site.

## Further Notes

**Order of work.** Triage the hosted CI run first. The gate check with its evidence format, the benchmark, and the documents touch separate files and can go in parallel. Phase 2 follow-ups change the input gate, so they come before the benchmark measurements and manual scripts that count for the gate. The release candidate, fresh-machine installs and final evidence come last, on one commit with no further code changes.

**Owner decisions (2026-12-22).** MIT licence; test file counts corrected to 50 and 35; benchmark on the hosted `ubuntu-24.04` x86_64 runner; real-Agent run on the current Sonnet model; site on GitHub Pages. The real-Agent run still needs a model credential from the owner.

**Needed from the owner.** A fresh macOS machine and a fresh Ubuntu machine with a display, a real GNOME Wayland session, and a macOS machine for the manual scripts.

**Known risks.** The latency targets now follow nine runs on the benchmark machine, so a click can become about half slower and still pass. Each CI e2e job has a 20-minute limit, and the first shard also runs the gate checks, so it is the most likely to time out. The updater offers a release only 6 hours after publication, so the candidate's update test needs that wait.

### Hosted CI findings (run 50973245542, 2026-12-22)

- **Fixed: macOS unit.** macOS adds `__CF_USER_TEXT_ENCODING` to every process, so the `browser_run` child did not have an empty environment. The child now clears it.
- **Fixed: Wayland focus.** The e2e session did not name itself GNOME, so the focus guard never ran. Mutter also refuses focus changes without real input, so the harness now taps a key through mutter.
- **Fixed: covered Space windows (product defect).** On Wayland and macOS, Chrome marks the page of a fully covered window as hidden, draws no frames and stalls mouse input. Measured on mutter with Chromium 161: 0 frames per second and a mouse move not answered within 4 s. The owner approved focus emulation on 2026-12-22: it is on while an Agent's debugger session is attached, and waits for a frame are limited to 500 ms. The page then draws 1 to 3 frames per second on Wayland, so recordings of a covered Space have few frames.
- **Fixed: take-over hotkey on Wayland (product defect).** `chrome.windows.getLastFocused` can name an older window after a new one takes the focus, so the hotkey did nothing in a Space the Person had just opened. It now looks for the focused window in the full list.
- **Fixed: Brave.** Every Brave test timed out at start because the harness registered the Broker in the profile. Brave looks in per-user folders, as the installer already knows.
- **Fixed: macOS harness.** Downloads went to the runner's real Downloads folder, the runner asks for reduced motion, `/tmp` is a link to `/private/tmp`, and the preview test sampled a pixel under the Agent's edge light.
- **Partly fixed: `browser_scroll` (product defect).** It could return before the page had moved when frames came slowly. It now reads the position after a frame and gives the scroll time to start. It still happened once on macOS Brave afterwards (ticket 01).
- **Fixed: Brave test defaults.** Brave changes the colours a web page reads from a canvas, and asks before it closes a window with several tabs. The screenshots were correct.
- **Run 50984609824 (80aeebe):** 20 of 21 jobs passed, including macOS, macOS Brave and all Wayland jobs. Linux Brave failed on the canvas colours.
- **Fixed: agent field (product defect).** The field could stay on the page after Take over when a covered window stopped its fade.
- **Flaky files** are listed in ticket 01.
