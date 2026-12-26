# Phase 4 — Scripts, reports, video

Status: resolved

Source: Roadmap, Phase 4 (exit gate G4). Builds on the PRD, the Architecture design and the Technical specification (frozen for 1.0), on Phase 2 (G2: Automation engine, Input gate, screenshots, network and console capture, action receipts) and on Phase 3 (G3: overlay visuals, Dock, Overview, hand-off notices, recovery).

## Phase dates

- Started 2026-12-21; G4 closed locally 2026-12-21 (see G4 status below).
- The hosted CI matrix has confirmed G2 and G3 since (see their specs).

## G4 status

- `npm run check:g4` passes locally on arm64 Chromium 161 (no Google Chrome build exists for this machine) with ffmpeg present, so the MP4 and GIF export test ran.
- **G4 holds on the whole hosted CI matrix** (runs 51857330512, 51862107612 and 51870816380 on c5c37ab, 2026-12-26, no retry of a test: Linux x64 (headless, xvfb, openbox, Wayland), Linux arm64, macOS, and Brave on Linux and macOS).
- Standards and spec reviews were run through Codex; findings were fixed except two known limits: a recording does not capture the Person's own actions while the Person holds control (the debugger is detached), and report request capture reads the engine's 400-entry network log.

## Problem Statement

An Agent can drive a Space one tool call at a time, but a long or repeated flow costs one model turn per step. A Person (QC, another developer) who wants to reproduce a bug an Agent found has only the Agent's memory: there is no written, step-by-step report that keeps captured facts apart from the Agent's claims, and no video. The Dock and Overview have "Side panel" entries that open a placeholder page, so the Person cannot see the report as it is built, browse the tab's network and console, or stop a recording. The toolbar badge has a `REC` state and the Dock has a recording mark, but nothing ever sets them. There is no demo site with known bugs to try any of this on.

## Solution

Phase 4 builds the three remaining Agent-facing tools and the Person's side panel, and ends at gate G4:

- `browser_run`: an Agent runs a whole flow from one script in a sandboxed child process. Each script call goes through the same engine paths as the individual tools, so it has the same real input, checks and Person-override behaviour.
- `browser_report`: an Agent builds a repro report while it reproduces a bug. Requests, statuses, timings and screenshots are captured by browser-pact; step text, notes, expected values and the hypothesis are the Agent's and are labelled so. Export writes Markdown, JSON and one screenshot per step.
- `browser_record`: an Agent records a Space tab as screencast frames with a timeline, then exports a self-contained HTML player, or MP4 or GIF when ffmpeg is installed. While recording, the Dock, dot field and edge light are hidden and the toolbar shows `REC`.
- Side panel: a Chrome side panel beside a Space tab with Repro, Network, Console and Controls tabs, Copy bug report, Save as evidence and Stop recording.
- Demo shop: an invented store with four planted, switchable bugs, for trying reports, recordings and the side panel.

G4 holds when the e2e files `report`, `record`, `record-start-restart` and `panel`, and the unit files `run-sandbox`, `report`, `recorder` and `demo-shop`, pass on the whole CI matrix, with the G1, G2 and G3 gates still green.

## User Stories

### Scripts (`browser_run`)

1. As an Agent, I want to run a whole flow from one script file or inline script, so that a 20-step flow costs one model turn instead of twenty.
2. As an Agent, I want the script to return only what it returns, so that my context is not filled with every step's output.
3. As an Agent, I want to re-run the same script file after fixing it, so that I iterate without resending the code.
4. As an Agent, I want script files checked (absolute path, `.js`, `.mjs` or `.cjs`, at most 1 MB, regular file, host file rules), so that a script path can never read something I may not read.
5. As an Agent, I want an inline script of at most 100,000 characters, so that small flows need no file.
6. As an Agent, I want `args` passed to the script as JSON, so that one script serves many inputs.
7. As an Agent, I want the full script API (click, type, fill, select, press, hover, scroll, drag, upload, dialog, navigate, reload, wait, sleep, snapshot, url, evaluate, assert, log, step), so that anything a tool does a script can do.
8. As an Agent, I want each script call to use real input, top-hit checks and settle exactly like the tools, so that script runs behave like manual runs.
9. As an Agent, I want a null or empty target refused with `BAD_REQUEST` except for `type` and `scroll`, so that a mistake fails early and clearly.
10. As an Agent, I want calls to run one at a time in order, so that scripts are deterministic.
11. As an Agent, I want a call that throws to throw inside the script with `code` and `message`, so that my script can catch and recover.
12. As an Agent, I want a script that returns without awaiting its calls to still have them run before success, so that a forgotten `await` does not silently drop steps.
13. As a Person, I want `USER_IN_CONTROL`, `STOPPED` and `SPACE_CLOSED` to kill the script at once and be uncatchable, so that a script can never act after I take over or stop it.
14. As a Person, I want a sleeping script to stop when I take over, so that waiting scripts do not wake up and act later.
15. As an Agent, I want losing the extension to stop the script, so that nothing runs against a dead browser.
16. As an Agent, I want a stopped run to say "browser_run stopped at step N, line L; the steps before it ran", so that I know what happened.
17. As an Agent, I want a timeout (`timeoutMs` 1000–600,000, default 120,000) to kill the script with `TIMEOUT`, so that a hung script cannot hold the Space.
18. As an Agent, I want a step limit (`maxSteps` 1–5000, default 1000) to fail the run with `STEP_LIMIT`, so that a loop cannot run forever.
19. As an Agent, I want an out-of-memory or crashed script to return `SCRIPT_ERROR`, so that I can tell a script failure from a tool failure.
20. As an Agent, I want a result with ok, steps, ms, result, error (code, message, step, op, line), logs and the last 40 calls as a trail, so that I can debug a failed run.
21. As an Agent, I want a failed run to add a page snapshot (not while paused), so that I see where the script stopped.
22. As an Agent, I want logs limited to 200 entries of 2000 characters each, so that a noisy script cannot flood my context.
23. As an Agent, I want requests of an ended script refused with `run.cancel`, so that leftover calls cannot act after the run is over.
24. As a security reviewer, I want the script to run in a child Node process under the permission model with an empty environment and no IPC, so that a script has no file, child-process or worker access.
25. As a security reviewer, I want a watchdog that kills the child if the MCP server dies, even by SIGKILL, so that no orphan script keeps running.
26. As a security reviewer, I want a child message over 64 MB to fail the run, so that a script cannot exhaust server memory.
27. As an Agent, I want `step(title, {how, expect})` in a script to mark a step of a report on that tab, so that scripted runs produce readable reports.
28. As an Agent, I want values to cross the process boundary as JSON, so that the behaviour (dropped undefined, null for NaN) is predictable.

### Repro reports (`browser_report`)

29. As an Agent, I want `start` with a title, bug id, environment, preconditions, expected and actual, so that the report opens with the facts a developer needs.
30. As a developer reading a report, I want browser, viewport, date, start page and Agent name added automatically, so that I never rely on the Agent typing them.
31. As an Agent, I want to call `step` before each step with a title, a plain-words "how" and an "expect", so that the report reads as manual instructions.
32. As an Agent, I want `step` to close the previous step with its requests and a screenshot and return it, so that I see what the step caused.
33. As a developer, I want a step without "how" to list the Agent's recorded actions instead, so that scripted steps still show what ran.
34. As an Agent, I want to refer to requests only by `requestId`, so that I never type request details and cannot misstate them.
35. As an Agent, I want `note` with a `requestId` to add a purpose and expected-vs-actual fields, so that a key request explains what is wrong.
36. As an Agent, I want `note` without a `requestId` to add a note line to the current step, so that I can record an observation.
37. As an Agent, I want `update` to change fields, attempts (reproduced of total) and the hypothesis, so that I can refine the report as I learn.
38. As an Agent, I want `get` to return the draft with request ids and its Markdown, so that I can check it before export.
39. As an Agent, I want `export` to write `report.md`, `report.json` and `step-N.png` per step into a guarded folder or a default under the state folder, so that the report is a shareable bundle.
40. As a developer, I want captured facts (requests, statuses, timings, screenshots) labelled apart from the Agent's claims (step text, notes, expected values, hypothesis), so that I know what to trust.
41. As a developer, I want pages, XHR and Fetch, and anything that writes or fails listed per step, so that the relevant traffic is visible.
42. As a developer, I want images, scripts, styles and other resources only counted ("+ 12 images, 3 scripts"), so that the table stays short.
43. As a developer, I want pings, CSP reports and preflights ignored, so that noise stays out.
44. As a developer, I want identical GET or HEAD requests in one step shown as one row with a count, so that polling does not repeat.
45. As a developer, I want key requests to include the request body, response status and body (cut at 3000 chars) and a cURL, so that I can replay the call.
46. As a developer, I want the cURL to keep only safe headers and a placeholder for my own cookies, so that no session secret is in the report.
47. As a developer, I want credentials in headers, cookies and token fields masked as in network results, and long token-like compared values shortened, so that the report is safe to share.
48. As an Agent, I want limits of 60 steps, 200 recorded actions and 5 key-request details per step, so that reports stay bounded.
49. As a developer, I want the exact report layout (title line, reproduced count, start page, before you start, expected, actual, steps, key requests, likely cause, footer), so that every report reads the same.
50. As a developer, I want the footer to say which parts browser-pact captured and which the Agent wrote, so that provenance is explicit.
51. As a Person, I want the report to say "not verified; seen in N of M attempts" for the hypothesis, so that a guess never reads as a finding.
52. As a Person, I want reports held in memory only and frozen when the browser connection is lost, so that a half-built report is not reused against a dead browser.

### Recordings (`browser_record`)

53. As an Agent, I want `start` to begin a screencast of a tab, so that a bug can be shown as video.
54. As an Agent, I want `live` (default true) to keep the real cursor and labels in frames, and `live: false` to hide them and draw a cursor and click rings at export, so that I can choose a natural or a clean video.
55. As an Agent, I want `maxMinutes` (default 5, max 15) and an automatic stop at 400 MB, so that a forgotten recording cannot fill the disk.
56. As an Agent, I want `stop` to return the recording id, so that I can export it later.
57. As an Agent, I want `status` to show frames and size so far, so that I can check a recording is working.
58. As a Person, I want recordings stored owner-only under the state folder as JPEG frames and a timeline, so that other local users cannot read them.
59. As a Person, I want frames captured only when the page changes, at most 10 fps and at most 1920×1200, so that recordings stay small.
60. As a Person, I want the Dock, dot field and edge light hidden while recording, so that the video shows the page and not the tooling.
61. As a Person, I want the Shield still to work during recording, so that recording never weakens input protection.
62. As a Person, I want moving the mouse over the page to show the Dock briefly with a REC mark, so that I can still reach controls.
63. As a Person, I want the Dock to show as usual on a hand-off while recording, so that I never miss a request for help.
64. As a Person, I want the toolbar badge to show `REC` in red while a recording runs and nothing needs me, so that I know a recording is active.
65. As a Person, I want the badge `!` to win over `REC`, so that a hand-off is never hidden.
66. As an Agent, I want a recording on a tab with a report to caption each frame with the step title, the action and the step's requests, so that the video explains itself.
67. As an Agent, I want `export` as `html` by default, giving one player file with the steps beside the video, a scrubber with step marks, speeds, a "skip idle time" switch (`skipIdle`, `maxIdleMs` 300–10,000, default on) and a save-as-WebM button, so that a recording is shareable without tools.
68. As a developer, I want frames up to 60 MB embedded in the player and larger recordings read from a frames folder beside it, so that small recordings are a single file.
69. As an Agent, I want `mp4` and `gif` exports rendered by the same player in a headless Chrome with a temporary profile and piped to ffmpeg, so that the video matches the HTML player.
70. As an Agent, I want `FFMPEG_MISSING` when ffmpeg is not on the path, never an automatic install, so that I ask the Person first.
71. As a Person, I want recordings older than 7 days deleted, so that disk use stays bounded.
72. As a Person, I want a lost browser connection to stop the recording and finalise the captured frames, so that nothing is left half-written.
73. As an Agent, I want a pending recording start cancelled when the connection is lost, so that a later reconnect does not start a recording nobody asked for.
74. As an Agent, I want a recording restarted on the same tab after a stop (or after a navigation or debugger re-attach) to produce a new, valid recording, so that `record-start-restart` flows work.
75. As a Person, I want the recording hidden-effects state removed when a recording stops, is cancelled or the Space closes, so that the Dock and field return.

### Side panel

76. As a Person, I want a side panel that shows the active tab of its window if that tab is in a Space, so that detail follows what I am looking at.
77. As a Person, I want the panel to say nothing is shown when the active tab is not in a Space, so that it never exposes another window.
78. As a Person, I want a Repro tab that shows the report as it is built (steps, requests with status, time and purpose, compared values, likely cause), so that I can follow the Agent's reproduction.
79. As a Person, I want **Copy bug report** to copy the report Markdown, so that I can paste it into a ticket.
80. As a Person, I want **Save as evidence** to ask the Agent's server to export the report, so that the bundle lands on disk without the Agent being asked.
81. As a Person, I want a Network tab with filters (URL text, Fetch/XHR, documents, errors), so that I can find a request.
82. As a Person, I want to open a request to see payload, headers and response body with credentials masked, so that I can inspect it without seeing secrets.
83. As a Person, I want a Console tab with console messages and exceptions, so that I can see page errors.
84. As a Person, I want a Controls tab with Take over, Pause, Stop and Give back, so that I can act from the panel.
85. As a Person, I want the Controls tab to show elapsed time and **Stop recording** while recording, so that I can end a recording that has run long.
86. As a Person, I want **Stop recording** to make the Agent's server stop the recording and export `recording.html`, so that the video is saved.
87. As a Person, I want panel buttons to act only on my real clicks, so that no page can drive them.
88. As a Person, I want `Alt+Shift+R` to open the side panel for the focused Space tab, so that I can reach it from the keyboard.
89. As a Person, I want the Dock and Overview "Side panel" buttons to open the real panel, so that the placeholder is gone.
90. As a Person, I want panel data to be transient and not recovered after a restart, so that nothing sensitive is stored.
91. As a Person, I want nothing in the panel to appear in recordings, so that tooling never leaks into videos.
92. As a Person, I want network and console rows captured by the service worker for the tab, so that the panel works even when no Agent has asked for them.
93. As a Person, I want panel network rows masked the same way as network results, so that tokens never show in the panel.

### Demo shop

94. As a developer trying browser-pact, I want a dependency-free demo store (catalog, product pages, cart, discount codes, checkout, sign-in; in memory), so that I have a realistic site to try reports on.
95. As a developer, I want four planted bugs (stale form key add-to-cart 500, discount growing on quantity change, ZIP starting with 0 hanging checkout, stale cart badge after removal), so that each report and recording flow has a known target.
96. As a developer, I want a `/bugs` page to switch each bug, and `DEMO_BUGS=off` to disable all, so that I can test fixed and broken behaviour.
97. As a developer, I want the form key expiry configurable and expirable from `/bugs`, so that the stale-key bug is reproducible on demand.
98. As a developer, I want `npm run demo-shop` to serve it on its fixed port, so that tests and manual tries use the same address.

### Security and recovery

99. As a security reviewer, I want script file paths, report export folders and recording folders to follow the path guard rules, so that no tool writes or reads outside guarded locations.
100. As a security reviewer, I want reports, network rows and panel data to be masked before anything reaches the Agent or the panel, so that credentials never enter model context.
101. As an Agent, I want recordings stopped and finalised, pending starts cancelled, reports frozen and engine state dropped when the browser connection is lost, so that nothing refers to a dead browser.
102. As a Person, I want taking over or stopping a Space to cancel an in-flight script, so that I always win.

### Gate

103. As the maintainer, I want the G4 e2e and unit files written first and failing only for missing features, so that tests-first stays honest.
104. As the maintainer, I want a `check:g4` command requiring the G4 files and the G1, G2 and G3 gates, so that Phase 4 closes on evidence.
105. As the maintainer, I want the Phase 4 dates and verification state recorded, so that later phases can be estimated.

## Implementation Decisions

- **Tool contracts are frozen.** The `browser_run`, `browser_report` and `browser_record` schemas and the Agent instructions already ship; Phase 4 builds the behaviour behind them. `check:tool-schemas` stays green with no change to names, parameters, defaults or limits.
- **Script runner** is a MCP-server-side module that starts one child Node process per call under the permission model with the flags, empty environment and no IPC channel from the Technical specification. A shell watchdog ties the child's life to the server's. The protocol is JSON lines: the server sends start and replies; the child sends call, log, done and fail. The runner owns the run id, the step counter, the trail and the limits. It is separate from the engine; every op maps to an existing engine method so no new input path exists.
- **Run lifecycle** listens to control events (not just call results) so that a sleeping script is stopped by `USER_IN_CONTROL`, `STOPPED` and `SPACE_CLOSED` and by loss of the extension. These stops are not catchable in the script. At the end of a run the runner sends `run.cancel` so the extension refuses leftover queued commands that carry the run id.
- **Script file rules** reuse the evaluation-file path rules (shared with `browser_evaluate` `file`), not a second implementation.
- **Report builder** is a pure module on the MCP side: it takes captured request records, screenshots, recorded actions and Agent text and produces the draft, the Markdown and the JSON. Facts and claims are separate fields all the way to export. Request selection (list, count, collapse, ignore), limits, cURL header whitelist, body truncation and masking are all decided here, using the existing credential-mask rules. The Markdown layout is exactly the one in the Technical specification.
- **Report data path**: the engine's existing network capture supplies requests by id; a step closes by freezing the requests since the previous step and taking a screenshot through the existing capture path. Reports live in memory, are keyed by tab, and are frozen on connection loss.
- **Recorder** is an MCP-side module that owns screencast start and stop, frame filtering (change only, ≤ 10 fps, size cap), the timeline (frame times, actions with points, steps and requests of a same-tab report), size and time limits, retention and finalisation. It sets a recording mode (`live`, `clean` or none) on the extension through the existing `record.state` operation; the extension uses the mode to hide the Dock, field and edge light, show a REC mark, and set the badge. The Shield is unaffected.
- **Recording storage** is owner-only under the state folder, one folder per recording, with the id format from the specification. A cleanup pass deletes recordings older than 7 days on server start.
- **Player and export**: one HTML player page, shared by the HTML export and by the headless render for MP4 and GIF. The player is built from the timeline and frames; frames up to 60 MB are embedded, above that it reads a frames folder. MP4 and GIF render the same player in a headless Chrome with a temporary profile and pipe frames to ffmpeg. A missing ffmpeg returns `FFMPEG_MISSING`. In `live: false` mode the player draws the cursor and click rings from the timeline.
- **Side panel** is an extension page with its own bundle, opened per tab through the Chrome side panel API (already a permission). It reads state from the service worker, shows the active tab of its window only if that tab is in a Space, and receives report and recording data through the existing `panel.report` operation. Buttons send background messages; `save-report` and `stop-recording` are forwarded to the owner's server as the existing `panel` event. The panel acts only on trusted clicks and stores nothing.
- **Network and console capture for the panel** is the service worker's own capture of the tab, independent of any Agent engine state, using the same masking as network results. It is transient and bounded.
- **Hotkey** `open-panel` (`Alt+Shift+R`) is added to the manifest commands and acts on the focused Space tab; outside a Space it does nothing. The Dock and Overview card-menu "Side panel" entries call the same function, replacing the Phase 1 placeholder.
- **Badge and Dock recording flag** are driven by `record.state`; the Phase 3 badge function already ranks `!`, then `REC`, then count. No new control transitions are added.
- **Connection loss** extends the Phase 3 cleanup: scripts killed, recordings stopped and finalised, pending starts cancelled, reports frozen, panel data dropped.
- **Demo shop** is a dependency-free Node server on the fixed port (8790) with in-memory state, the four bugs and `/bugs` switches; it is a test and demo fixture, not shipped in the release tarball.
- **Wire changes** are additive only (panel messages between page and service worker; recording-mode and panel hooks already in the protocol). No change to the Broker protocol version.
- **Documents and code describe behaviour on its own terms**; they do not refer to other products or sources.

## Testing Decisions

- A good test checks external behaviour through the highest seam: what an MCP client gets back (results, error codes, files written) and what the Person sees and can do in the real browser (badge text, Dock state, panel content). It does not test private helpers, call order or CSS class names beyond stable test hooks. Tests are never loosened to get green; the Technical specification wins on any disagreement.
- **Seams** (all existing; no new seams):
  1. **E2E through the harness**: real Chrome, the built extension, the real Broker and MCP server, the Person simulated by trusted events, against the test site and the demo shop. This carries the whole G4 e2e list.
  2. **Unit at pure module interfaces** for logic e2e cannot isolate cheaply: the script sandbox (no file, network, child process; hard stops; limits; protocol), report building and Markdown, the recorder (limits, retention, timeline, finalisation), and the demo shop (bugs and switches). ffmpeg paths use a fake binary in unit tests; the real ffmpeg path runs in e2e only where ffmpeg is present, and is skipped with a reason elsewhere.
- **G4 e2e files**: `report` (start, step, note, update, get, export on the demo shop; masking; limits; the shop's bugs appear as key requests), `record` (start, stop, status, export html; hidden effects and REC mark; badge `REC`; hand-off during recording; ffmpeg export when present), `record-start-restart` (stop then start on the same tab; restart after navigation or debugger re-attach; connection loss finalises), `panel` (Repro, Network, Console, Controls; Copy bug report; Save as evidence; Stop recording; trusted clicks only; hotkey; not shown outside a Space).
- **G4 unit files**: `run-sandbox`, `report`, `recorder`, `demo-shop`.
- **Tests first** (Roadmap rule): the first ticket writes the G4 e2e and unit files and any new test fixtures they need, which must fail only for missing features. `check:g0` classifies G4 files like G1 to G3, and a `check:g4` command requires G4 plus the G1 to G3 gates.
- **Flakiness**: keep the existing retry-once with flaky reporting for e2e; unit tests are never retried. Recording tests use frame counts and timeline content with tolerance, never exact timing.
- **Prior art**: the Phase 1 to Phase 3 e2e and unit files; the harness, the trusted-event helper for the Person, the tool helpers; the evaluation-file, credential-mask and path guard unit tests; the Phase 3 badge and overview-card unit tests; `node --test` on TypeScript by type stripping.

## Out of Scope

- Installer, doctor, release build, updater, focus guard (Phase 5). The demo shop is not shipped in the release.
- Brave and full CI tier coverage, benchmark, manual scripts and documents (Phase 6).
- Any feature beyond the 1.0 PRD: audio, cross-tab recordings, editing recordings, uploading reports anywhere, persisting reports across restarts, window-level (non-tab) recording.
- Persisting panel data across a service worker or Chrome restart.
- Network access for scripts on Node versions where the permission model cannot block it; the sandbox scopes the script and is not a security boundary against a hostile Agent.

## Further Notes

- Before starting, run the real standards and spec review of the Phase 2 and Phase 3 diffs and check the hosted CI matrix; both are still open and Phase 4 relies on G2's capture, relay and engine paths and on G3's badge, Dock and Overview.
- Suggested ticket order: G4 tests, fixtures and `check:g4` first; demo shop; script runner and sandbox; `browser_run` engine mapping and stop rules; report builder and `browser_report`; recording-mode hooks (hide effects, REC mark, badge); recorder and `browser_record` start, stop, status; HTML player and export; ffmpeg export; side panel shell and open paths (Dock, Overview, hotkey); panel Repro and Controls; panel Network and Console; connection-loss cleanup for Phase 4 state; G4 gate.
- Risks: Node permission-model differences across Node 24.15+ and 26; screencast frame volume and memory on long recordings; WebM saving inside the player on headless Chrome; ffmpeg absent on most CI runners (install it on the CI image for the export tests); side panel API behaviour across Chrome and under automation.
- Record start and end dates of this phase. After G4 re-estimate Phases 5 to 7.
