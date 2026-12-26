# Phase 2 — Engine and input gate

Status: resolved

Source: Roadmap, Phase 2 (exit gate G2). Builds on the PRD, the Architecture design and the Technical specification, which are frozen for 1.0, and on Phase 1 (G1), which left the Broker, the Broker client, the service worker authority, the CDP policy, the local-file guard, the Shield and a basic Dock in place.

## Phase dates

- Phase 2 starts on the day its first ticket is claimed. Record start and end dates here, so the remaining phases can be estimated after G2.
- Started 2026-12-20 (ticket 01 claimed). Ended 2026-12-20 (ticket 18).
- Verification state: `npm run check:g2` passes locally (31 files: the G2 unit and e2e files and the G1 gate) and `npm test` passes, on Linux arm64 with Chromium 161, headless. **G2 holds on the whole hosted CI matrix** (runs 51857330512, 51862107612 and 51870816380 on c5c37ab, 2026-12-26, no retry of a test: Linux x64 (headless, xvfb, openbox, Wayland), Linux arm64, macOS, and Brave on Linux and macOS).
- Known limits, to settle before G6: the MCP side does not yet turn "check before retrying" into "retry" for actions of several batches; scrollbars and borders are not excluded from the `INPUT_BLOCKED` judgement; `waitForText` counts text occurrences instead of installing a mutation watcher.

## Problem Statement

An Agent can now own a Space, open tabs, navigate, evaluate JavaScript and send policy-checked raw CDP, but it cannot yet work a page the way a person does. It has no way to see a page (no snapshots, screenshots, network, console or frames), no way to pick an element (no refs or selectors), and no way to act (no click, type, select, press, hover, scroll, drag, dialog, upload or download handling). It also cannot tell whether an action worked: there are no receipts and no settle or wait logic. Every one of these tools still answers the not-implemented marker.

The hard part is the input gate. Today the Shield only keeps the Person's input out between Agent actions. During an Agent action the Person's clicks and keys must still not reach the page, and the Agent's events must reach exactly the element they were aimed at, in the right frame, even while the Person is hammering the mouse. Until that holds, no later feature (agent cursor, overview previews, scripts, reports, recordings) can be trusted, because all of them drive or capture pages through this engine.

## Solution

Phase 2 builds the Automation engine in the MCP server and the native input gate in the service worker and overlay, and ends at gate G2:

- The Automation engine: per-tab state, element resolution (refs, text, XPath, CSS, coordinates), accessibility snapshots with stable refs, waits and settle, and action receipts.
- The input gate: `input.batch` with permits, frame routing, focus checks, the human-input race rules, `INPUT_BLOCKED` detection, input deadlines and drags.
- The tools: `browser_snapshot`, `browser_screenshot`, `browser_wait`, `browser_network`, `browser_console`, `browser_events`, `browser_frames`, `browser_click`, `browser_hover`, `browser_select`, `browser_type`, `browser_press`, `browser_scroll`, `browser_drag`, `browser_dialog`, `browser_upload`, `browser_downloads`, `browser_intercept`, `browser_emulate`, `browser_trace`, `browser_debug`. `browser_cdp` now routes `Input.*` through the gate instead of answering `UNSUPPORTED`.
- Screenshot and preview capture in the service worker, including the overlay hidden for one frame and Space preview capture used later by the overview.

`browser_run`, `browser_report` and `browser_record` keep the not-implemented marker until Phase 4.

G2 holds when the e2e files `acceptance`, `navigate-input`, `human-input-race`, `input-blocked`, `input-deadline`, `iframes`, `results`, `files`, `emulation`, `emulation-hidpi`, `screenshot-settle` and `preview-capture` pass on the whole CI matrix, with the G1 gate still green. The unit files that cover the pure parts of the engine and gate (listed under Testing Decisions) pass as well.

## User Stories

### Seeing the page

1. As an Agent, I want an accessibility snapshot of a tab with one line per node and `@refs`, so that I can choose targets without guessing selectors.
2. As an Agent, I want the snapshot to start with `url:` and `title:` lines, so that I know which page I am looking at.
3. As an Agent, I want a viewport snapshot by default and a full-page snapshot on request, so that I can keep the output small.
4. As an Agent, I want `maxLines` and a clear truncation note, so that a huge page never floods my context.
5. As an Agent, I want a snapshot `root` (a ref, a selector, an iframe or `main`), so that I can read just the panel I work in.
6. As an Agent, I want refs to keep their numbers across snapshots until the page navigates, so that I can act on an element I saw earlier.
7. As an Agent, I want a stale or unknown ref to fail with `ELEMENT_NOT_FOUND` and the exact "take a new snapshot" message, so that I know how to recover.
8. As an Agent, I want unnamed containers collapsed and noise roles skipped, so that the snapshot shows what matters.
9. As an Agent, I want checked, pressed, expanded, selected, disabled, focused, level and href shown as properties, so that I can read the state of controls.
10. As an Agent, I want draggable elements marked `[draggable]` with a ref, so that I can plan drags.
11. As an Agent, I want iframe content, including cross-site iframes, stitched into the snapshot at its `<iframe>`, so that I see the whole page.
12. As an Agent, I want the overlay's own nodes excluded from snapshots, so that I never see the Shield or Dock.
13. As an Agent, I want password fields and masked values never shown, so that secrets stay out of my context.
14. As an Agent, I want a screenshot of the viewport in CSS pixels, so that coordinates match what I click.
15. As an Agent, I want full-page and element-clip screenshots, so that I can capture long pages and single elements.
16. As an Agent, I want png, jpeg and webp with quality, a save path, `overwrite` and `inline` control, so that I can choose where images go.
17. As an Agent, I want large images without a path saved to the captures folder, so that they do not blow up my context.
18. As an Agent, I want `hiDpi` to return device pixels and report `scale`, so that I can inspect fine detail.
19. As an Agent, I want the overlay hidden for the capture unless I ask for it, so that screenshots show the real page.
20. As an Agent, I want a screenshot taken after the page has settled, so that I do not capture a half-rendered page.
21. As an Agent, I want a pinch-zoomed viewport captured as it is and `scale` reported, so that zoom is not silently reset.
22. As an Agent, I want the network log of a tab (list, get, clear) with filters and credentials masked, so that I can see what the page called.
23. As an Agent, I want console messages, exceptions with stacks and log entries with sequence numbers, so that I can find page errors.
24. As an Agent, I want raw CDP events for the domains I enabled, masked, so that I can use advanced features.
25. As an Agent, I want the frame tree with cross-site iframes, session ids, owner refs and names, so that I can target a frame.

### Choosing and resolving targets

26. As an Agent, I want targets by ref, `text=`, `text="..."`, `xpath=`, `css=`, bare CSS or `x,y`, so that I can name elements in whichever way fits.
27. As an Agent, I want the search to go top document first, then same-origin iframes and open shadow roots, then cross-site iframes, so that results are predictable.
28. As an Agent, I want visible matches preferred over hidden ones, so that I act on what the Person sees.
29. As an Agent, I want `ELEMENT_AMBIGUOUS` with up to five safe candidates, so that I can make the target unique.
30. As an Agent, I want candidate names that never leak typed values or password fields, so that disambiguation never exposes secrets.
31. As an Agent, I want Playwright-only syntax refused with a hint, so that I learn the supported forms.
32. As an Agent, I want `ELEMENT_NOT_ACTIONABLE` with what covers the element, so that I can close the cover or pass `force`.
33. As an Agent, I want a removed node to give the "no longer in the page" message, so that I can tell it from a covered one.

### Waiting and settling

34. As an Agent, I want `browser_wait` on selector state, text, text gone, URL, a page function, network idle, load and a delay, all required together, so that I can wait for exactly what I need.
35. As an Agent, I want waits to check every frame, so that iframe content counts.
36. As an Agent, I want a wait timeout to name the condition still false, so that I know what went wrong.
37. As an Agent, I want a wait to end at once with `USER_IN_CONTROL` when the Person takes over, so that I stop cleanly.
38. As an Agent, I want a request counted as finished 150 ms after its response, so that keepalive beacons never hold a wait open.
39. As an Agent, I want an after-action snapshot only after requests have finished and the DOM has been quiet for 120 ms (at most 1.5 s), so that I see the result of my action.
40. As an Agent, I want `waitForText` to count only text that appears because of my action, so that old text cannot fool me.
41. As an Agent, I want a `waitForText` timeout to say "The action ran", so that I do not repeat the action.

### Acting on the page

42. As an Agent, I want to click with button and click count, so that I can press, double-click and right-click.
43. As an Agent, I want the click to check the element is the top hit unless `force`, so that I never click a covering element by mistake.
44. As an Agent, I want an optional humanlike mouse path, so that sites that watch pointer motion still work.
45. As an Agent, I want to hover, so that I can open menus and tooltips.
46. As an Agent, I want to select native `<select>` options by value or visible label, with `input` and `change` events, so that dropdowns work.
47. As an Agent, I want a clear message when the target is not a `<select>`, so that I use click-then-click for custom dropdowns.
48. As an Agent, I want to type text into a target, with `clear`, `submit` and `slowly`, so that I can fill fields and canvas editors.
49. As an Agent, I want typing to stop with a clear error if focus moved before the first key, so that text never lands in the wrong field.
50. As an Agent, I want `INPUT_INTERRUPTED` when focus moved after the field was cleared, so that I know to check the page.
51. As an Agent, I want `receivedBy` when another element took the text, so that I can detect misrouted input.
52. As an Agent, I want to press keys and chords in Playwright syntax with `repeat`, so that I can use shortcuts, Tab and Enter.
53. As an Agent, I want `ControlOrMeta` to mean Meta on macOS, so that one script works everywhere.
54. As an Agent, I want to scroll with a real wheel at a target or the viewport centre and return when scrolling stops, so that I do not wait a fixed delay.
55. As an Agent, I want to drag with pointer events or native HTML5 drags and be told which `kind` happened, so that both kinds of page work.
56. As an Agent, I want a drag into or out of a cross-site iframe refused with `ELEMENT_NOT_ACTIONABLE`, so that I never get a silent half drag.
57. As an Agent, I want to accept or dismiss alerts, confirms and prompts, even while other commands are queued, so that a dialog never wedges a Space.
58. As an Agent, I want to upload files to a file input or a button that opens the chooser, so that I can attach files.
59. As an Agent, I want upload paths checked by the host file rules, so that I cannot attach files the Person did not allow.
60. As an Agent, I want to list, wait for and save downloads, so that I can collect files a page produced.
61. As an Agent, I want a tab that closed itself after starting a download to say so, so that I look in downloads instead of retrying.
62. As an Agent, I want a short `label` on each action, so that the Person sees what I am doing.

### Receipts

63. As an Agent, I want each action result to say what it did (`clicked`, `at`, `typed`, `value`, `receivedBy`, `kind`), so that I can confirm it.
64. As an Agent, I want `disabled: true` and a note when I clicked a disabled control, so that I know why nothing happened.
65. As an Agent, I want up to ten requests the action started with method, URL, status and time, so that I can see what the click caused.
66. As an Agent, I want images, fonts, styles, scripts, media, pings and the like left out of that list, so that it shows API calls.
67. As an Agent, I want analytics traffic counted as `telemetry` and not listed, so that noise stays out.
68. As an Agent, I want request URLs without credentials, fragments or query values, so that secrets never reach my context.
69. As an Agent, I want `requests: false` to leave the list out, so that I can save tokens.
70. As an Agent, I want `navigated` true or `"same-document"`, so that I can tell a page load from a route change.
71. As an Agent, I want `modal` with its name and buttons when an action opened an HTML dialog, so that I can answer it.
72. As an Agent, I want `popups` (joined to my Space) and `dialog` when an action opened new tabs or a JavaScript dialog, so that I do not lose them.
73. As an Agent, I want toggle `state` after clicking a checkbox, switch or disclosure, so that I can verify it.
74. As an Agent, I want `url` and `title` only when they changed since I last saw them, so that results stay short.
75. As an Agent, I want `snapshot: true` to add a snapshot, or `snapshot skipped: <reason>`, so that I need fewer calls.

### Advanced tools

76. As an Agent, I want to mock or block requests by URL pattern, also inside cross-site iframes, so that I can test failure cases.
77. As an Agent, I want interception lifted while the Person has control and re-applied after, so that I never break the Person's browsing.
78. As an Agent, I want device emulation by preset or by size, scale, mobile, user agent, touch, colour scheme and offline, so that I can test responsive pages.
79. As an Agent, I want emulation re-applied after control returns and after a new debugger session, and lifted while the Person drives, so that the Person sees the real page.
80. As an Agent, I want `reset` to clear emulation, so that I can return to the normal view.
81. As an Agent, I want to record a Chrome trace with a metrics summary saved to a safe path, so that I can profile pages.
82. As an Agent, I want a trace path that exists to be refused while the trace keeps running, so that I can retry without losing it.
83. As an Agent, I want to set breakpoints, pause, step and read call frames and locals, so that I can debug page scripts.
84. As an Agent, I want `browser_cdp` to send `Input.*` through the input gate, so that raw input obeys the same safety rules.
85. As an Agent, I want `browser_capabilities` to report whether the input gate is available, so that I can plan around it.

### The Person

86. As the Person, I want none of my clicks or keys to reach the page during an Agent action, so that I never break its work by accident.
87. As the Person, I want my input to work again the moment I take over, so that I am never locked out.
88. As the Person, I want a human press or release during an Agent click to be blocked or reported, so that no click lands on a wrong element.
89. As the Person, I want my own drop during an Agent drag cancelled, so that nothing is dropped where I did not mean.
90. As the Person, I want the Agent to get `USER_IN_CONTROL` the moment I take over, even mid-action, so that it stops at once.
91. As the Person, I want my drags not swallowed after an Agent drag, so that drag interception is only ever on during the burst.
92. As the Person, I want emulation and interception lifted while I drive, so that I browse normally.
93. As the Person, I want a Chrome dialog that blocks input detected and the Agent told to hand off, so that it asks me to close it.
94. As the Person, I want the Agent never to learn a typed password character from an error message, so that secrets stay private.
95. As the Person, I want the Shield to come back after a burst, so that I stay locked out only while the Agent drives.

### Failure behaviour

96. As an Agent, I want `TIMEOUT` when nothing was dispatched before the deadline, so that I know retry is safe.
97. As an Agent, I want `INPUT_INTERRUPTED` with `data.dispatched` when some input went out, so that I know to check the page first.
98. As an Agent, I want a burst that succeeded to count as success even if the deadline passed only while the gate was being restored, so that I never repeat a done action.
99. As an Agent, I want `INPUT_BLOCKED` when Chrome swallowed my input, with wording that says whether earlier input went out, so that I hand off and retry correctly.
100. As an Agent, I want a step to fail undispatched if the permit has under 100 ms left, so that no event goes out unprotected.
101. As an Agent, I want a document that does not answer a permit request asked again every 400 ms up to about 3 s, never past the deadline, so that slow frames still work.
102. As an Agent, I want a navigation during input to fail cleanly, with the dispatched count, so that I know what happened.

### Maintainers

103. As the maintainer, I want the 120-event typing burst against 10,000+ trusted human clicks to land zero human clicks and all 60 keystrokes, so that the central promise of the gate is tested.
104. As the maintainer, I want focus checks in one shared module used by the engine and the burst, so that both agree on what "focus moved" means.
105. As the maintainer, I want snapshot building tested from recorded accessibility trees, so that format changes show as test diffs.
106. As the maintainer, I want receipt URL redaction and telemetry hosts unit tested, so that no secret leaks through receipts.
107. As the maintainer, I want the engine to take no shortcut around the Broker, so that every page effect passes the gate and the CDP policy.
108. As the maintainer, I want the tool descriptions to say what the Behaviour column says, so that Agents behave well.
109. As the maintainer, I want the G2 tests written first and failing only for missing features, so that progress is measurable.
110. As the maintainer, I want the not-yet-built tools (`browser_run`, `browser_report`, `browser_record`) to keep the not-implemented marker, so that the G0 check still tells missing features from harness errors.

## Implementation Decisions

- **Engine module** (in the MCP server): per-tab state object with the limits in the Technical specification (network 400, console 400, raw events 1500, refs until navigation, frames live, emulation and interception rules until reset or reconnect, last seen URL and title). `ensureTab` enables `Page`, `Runtime`, `Network`, `Log` and DOM domains lazily; on `debugger-attached` it rebuilds domain state. The engine talks to the page only through the Broker's `cdp`, `input.batch` and `screenshot` operations.
- **Page-side logic** is plain JavaScript functions, stringified and run with `Runtime.evaluate` or `Runtime.callFunctionOn`. Focus checks live in one shared module imported by both the engine and the burst.
- **Element resolution**: target forms, search order (top document, same-origin iframes and open shadow roots up to 50 documents, then cross-site iframes through their own CDP sessions), visible before hidden, `text=` loose and exact rules, ambiguity with up to five safe candidates, stale-ref and not-actionable messages verbatim.
- **Snapshot builder**: pure function over recorded accessibility trees plus DOM snapshot data, stitching same-process and cross-site frames. Ref numbers allocated per `sessionId:backendNodeId`. Output format and rules exactly as in the Technical specification.
- **Receipts**: built in the specified order; a pure module for URL redaction, request filtering and telemetry host matching; `waitForText` uses a page watcher installed before the action.
- **Waits and settle**: polling over all frames; in-flight rule of 150 ms after response; settle of 120 ms quiet, at most 1.5 s; take-over ends waits with `USER_IN_CONTROL`.
- **Input gate, service worker side**: `input.batch` runs at the head of the Space's queue. It closes Chrome's native gate, runs steps (find destination document, identify frame, install a permit in that document only, dispatch with a re-check of Space control, revoke), then restores the shield. Timing values: permit lifetime 1.5 s (cleanup 500 ms), minimum 100 ms left, re-ask every 400 ms up to about 3 s and never past the deadline. Every document asked is revoked at the end of its step. A burst that no longer owns the gate asks for no permit.
- **Input gate, overlay side**: per-document permits, hit-testing through shadow roots and iframe content boxes (2D transforms), document id reporting, paint acknowledgement before inert when iframes are present, the human-race rules (cancel human `mousedown` but not `pointerdown`; block human activations between the Agent's press and release; report what the page saw on revoke), drag secret item and single admitted drop, late-injected overlays never answering `blocked`.
- **Input deadline**: one object shared by the deadline and its timer; the timer marks it expired before answering. Outcome table exactly as specified (`TIMEOUT`, `INPUT_INTERRUPTED` with `data.dispatched`, kept codes with a dispatched count, success when only gate restore ran late).
- **`INPUT_BLOCKED`**: detection by the specified trigger (mouse press, single printable key down), the worker asks the destination then every document of the tab, releases any pressed button, never names the key. The MCP side turns "check before retrying" into "retry" when no earlier batch of the action went out. The not-judged cases are as specified.
- **Drags**: `Input.setInterceptDrags` only for the burst's duration and never callable raw; pointer steps skipped once a native drag is intercepted; native steps with the page's drag data; cross-site iframe drag refused with `ELEMENT_NOT_ACTIONABLE`; aborted drag sends `dragCancel`.
- **`browser_cdp` and `Input.*`**: the Phase 1 `UNSUPPORTED` result is replaced by routing through the gate. The CDP policy order is unchanged.
- **Screenshots**: taken in the service worker so the overlay can be hidden for one frame; CSS-pixel scaling unless `hiDpi`; full-page, element clip, formats, owner-only files, captures folder for large images; screenshot waits for the page to settle. Preview capture for Spaces is a separate low-cost path used later by the overview and is tested here.
- **Dialogs, downloads, upload**: dialog events recorded per tab and answered with a command that bypasses the queue; downloads tracked per Space with wait and save through guarded paths; upload uses `DOM.setFileInputFiles` or chooser interception; all paths pass the host file rules.
- **Intercept and emulate**: rules and emulation state kept in the engine, applied through CDP, lifted on take over and re-applied on give back and on new debugger sessions; interception also reaches cross-site iframe sessions.
- **Trace and debug**: trace saves JSON and a metrics summary; an existing path is refused while the trace keeps running; the debugger tool wraps the JS debugger domain, with `state` and `evaluate` on the top paused frame.
- **Tool wiring**: the 21 tools above move from the not-implemented marker to real handlers using the Phase 0 schema source; error mapping stays `CODE: message` with `isError: true`. Tool descriptions say what the Behaviour column says.
- **No new wire operations beyond what the Technical specification lists** for `cdp`, `input.batch` and `screenshot`. If the Broker's forwarded list needs a change, that is a protocol change and needs an explicit decision first.
- **Authority stays in the service worker**: the engine is untrusted by the extension; every operation is re-checked against ownership, control state and the CDP policy there.
- **Chrome facts to respect**: `Input.setIgnoreInputEvents` resets when its debugger session detaches (fail open); Chrome routes input to cross-site frames by the last painted hit-test data; drag events cannot reach out-of-process iframes; MV3 service workers restart at any time, so burst and permit state must fail safe (shield restored) on restart.

## Testing Decisions

- A good test checks external behaviour through the highest seam: what an MCP client sees from a tool call, what a page observes, what the Person's simulated trusted events do. It does not test private helpers or the order of internal calls. Tests are never loosened to get green; the Technical specification wins on any disagreement.
- **Seams** (all existing; no new seams):
  1. **E2E through the harness**: real Chrome, the built extension, the real Broker and MCP server, driven as an MCP client, with the Person simulated by trusted events, against the test site. This carries the whole gate G2 list.
  2. **Unit at pure module interfaces**, for logic that e2e cannot isolate cheaply: snapshot building from recorded accessibility trees, selector errors and ambiguity naming, receipt URLs and telemetry hosts, input deadline, frame input routing, drag paths and focus checks.
- **G2 e2e files**: `acceptance` (includes the 120-event burst against 10,000+ human clicks), `navigate-input`, `human-input-race`, `input-blocked`, `input-deadline`, `iframes` (selectors, refs across snapshots, cross-site frames, shadow roots, `text=` rules), `results` (receipts), `files` (upload, downloads, popups), `emulation`, `emulation-hidpi`, `screenshot-settle`, `preview-capture`.
- **Unit files** to add: `snapshot`, `selector-errors`, `receipt`, `input-deadline`, `frame-input-routing`, `drag-paths`, `focus`.
- **Tests first** (Roadmap rule): the first tickets write the G2 e2e files and the extra test-site pages (result tables, ambiguous matches, console messages, drag and drop, upload and download, nested frames, a page Chrome blocks input on, a render-blocked page, changing waits, popups and dialogs) and the unit files. They must fail only for missing features, never from a harness error. `npm run check:g0` is extended to classify G2 files the same way as G1.
- **Open with the input gate** (Roadmap risk): `acceptance`, `human-input-race`, `input-blocked` and `input-deadline` come before the engine's reading tools.
- **Prior art**: the G1 e2e and unit files; `tests/e2e/harness.ts`, `tests/e2e/person.ts` (trusted human events), `tests/e2e/g1-tools.ts` (tool helpers); `tests/unit/broker-wire.ts`; `node --test` on TypeScript by type stripping.
- A new `check:g2` command requires all G2 files and the G1 gate to pass.

## Out of Scope

- Overlay visuals beyond the Shield and basic Dock: edge light, agent cursor and dot field (Phase 3 draws them; Phase 2 only relays cursor coordinates and labels to the top frame).
- The overview page, its previews UI, Saved Spaces, toolbar badge, hotkeys beyond take over, hand-off notifications, full checkpoint, restore and reclaim (Phase 3).
- `browser_run`, `browser_report`, `browser_record`, the side panel and the demo shop (Phase 4).
- Installer, doctor, release build, updater, focus guard (Phase 5).
- Brave and full-CI-tier coverage, benchmark, manual scripts and documents (Phase 6).
- Any feature beyond the 1.0 PRD.

## Further Notes

- This is the hardest and most detailed phase (Roadmap risk). Small tickets, each tied to named G2 tests, with spec and standards review on every change before merge.
- Seams come from the existing test layout and need no new decision. If the maintainer wants a different seam, say so before tickets are cut.
- Suggested ticket order: G2 tests and test-site pages first; shared focus module and input deadline; service worker `input.batch` with permits, frame routing and the race rules; `INPUT_BLOCKED`; drags; engine core with per-tab state, element resolution and snapshot; waits, settle and receipts; click, hover, type, select, press, scroll, dialog; screenshots and preview capture; network, console, events, frames; upload and downloads; intercept and emulate; trace and debug; `browser_cdp` `Input.*` routing and capabilities; G2 gate.
- Record start and end dates of this phase. After G2 the remaining phases are estimated from how long Phases 0 to 2 took.
- Risks: Linux window and focus behaviour can make e2e flaky (retry-once flaky report); MV3 service worker restarts during a burst must leave the shield restored.

## Phase 3 follow-up review

Reviewed `git diff ef252a6...b0bc78e`, from the final Phase 1 review fix through the Phase 2 close. The focused review covered capture (ticket 13), the cursor and label relay (ticket 04), and the input gate (tickets 04–09 and 12).

### Standards review

- The overlay message types mixed visual updates with gate requests, and the permit handler owned screenshot visibility. Cursor and label updates now have explicit one-way handlers in the top-frame overlay. The overlay also owns capture visibility and clears it on disconnect.
- Overlay replies and disconnects matched requests by frame or request number alone. Requests now match the exact overlay connection, with one cleanup path for replies, timeouts, aborts and send failures.
- Capture treated all CDP results as `any`. The capture path now declares the response shapes it reads.

### Spec review

- Ticket 04 required cursor coordinates and labels to reach the top frame. The overlay discarded mouse updates, which lacked the event type needed for press ripples, and keyboard-only bursts supplied no label. The relay now sends top-frame coordinates and event type after dispatch, publishes a separate label for each burst, and updates the Dock status from a supplied label. The gate rechecks control, deadline and permit time after opening native input.
- Ticket 13 required hiding the overlay for capture. Hiding it also hid the Shield blocker and started before layout measurement. Capture now hides the top-frame visuals after measurement, leaves the Shield in place, and finishes restoring visibility before a successor capture starts. Debugger detach waits up to five seconds for native capture to settle. Preview remains a small viewport JPEG and keeps the overlay visible.
- Ticket 13 also required preserving pinch zoom and HiDPI. Viewport capture now combines the requested device scale with pinch scale, includes content size in screenshot metadata, and uses the layout viewport offset for element clips. Full-page image sizing remains a follow-up.

### Hosted G2 status

On 2026-12-20, `gh run list` returned an empty list for `ducdv98/browser-pact`. The Actions API reported zero runs and zero registered workflows. The checked-in CI sharding includes the G2 e2e files, and the unit job includes the G2 unit files. G2 has no hosted results for Linux x64 Chrome, macOS or Brave.

### Local verification

`npm run typecheck`, `npm test` (380 tests) and `npm run check:g2` (including G1) passed with the review changes applied to the committed suite, using headless Chromium 161 on Linux arm64 for browser tests. Additional Chromium checks covered keyboard-only Dock labels, viewport-only preview options, and combined HiDPI and pinch zoom.

Typecheck also passed in the shared worktree. The shared-worktree unit run failed in the G0 classification test after it picked up concurrent Phase 3 fixtures for features still in development.

### Follow-up items

- **Capture and Overview (ticket 13).** Verdicts from Phase 6 ticket 04, 2026-12-24:
  - Full-page size: open, now fixed. The image had the size of the body from the top of the document, so it lacked the end of a page whose body has a margin and everything outside the body. It now has the document content size, as the Technical specification says. `screenshot-settle`: "a full-page image has the whole document, with what lies outside the body".
  - The Person-authorized preview for unowned Spaces: settled before (`Capture.preview` with a temporary session, used by the Overview). This ticket did not test it again.
  - Emulation across Take over and Give back during a capture: settled before, because a detach waits for the capture. `emulation`: "a capture in flight does not keep device emulation from the Agent or leave it to the Person".
- **Permit and deadline lifecycle (tickets 04 and 09).** Verdicts from Phase 6 ticket 03, 2026-12-22:
  - Revoke and restore documents that received a request even if their acknowledgement timed out: open, now fixed. `input-deadline`: "a page that answers only after the deadline gets its shield back" and "a permit whose acknowledgement got lost is revoked before the button is let go".
  - Bind cleanup to the original document, burst and debugger attachment: the burst was fixed in Phase 6 ticket 01 (`take-over`: "cleanup after Take over does not open the input gate of the next action"). Document and attachment were open, now fixed. `frame-input-routing`: "a frame claim that nobody takes expires, and a replaced document is not asked"; `iframes`: "keys do not go to a new document in the frame that had the focus". `background-authority`: "cleanup of the input gate never uses a later debugger attachment".
  - Cap retries at the remaining deadline: open, now fixed. `input-deadline` (unit): "an unanswered request is asked again for about 3 s and never waits past the deadline".
  - Report a timeout after partial dispatch as `INPUT_INTERRUPTED`: fixed before for timeouts inside the burst (`input-deadline`, unit and e2e). Open for the queue's own timeout and for the MCP server's, now fixed. `take-over`: "input that Chrome never answers does not hold up the next action"; `broker-client`: "allows the pause timeout reply to input.batch to arrive after the ordinary Broker deadline".
- **Input routing and races (tickets 05, 07 and 12).** Verdicts from the same ticket:
  - Document-scoped routing: open, now fixed. `iframes`: "keys do not go to a new document in the frame that had the focus" and "raw touches and held buttons stay with the frame they started in, one command at a time".
  - Transformed frame coordinates: open, now fixed; the click in a scaled iframe missed too, and the Agent was told it landed. `iframes`: "clicks land where they are aimed in scaled, rotated and skewed iframes"; `frame-input-routing`: "maps points of a skewed frame, whose sides are not at right angles".
  - Ongoing touch routing: open, now fixed; raw touches never reached a page. `iframes`: "raw touches and held buttons stay with the frame they started in, one command at a time".
  - Remove the unused frame claim map: open, now removed from `overlay-gate.ts`. Nothing read it, so no test can show it.
  - Expire unconsumed claims: open, now fixed. `frame-input-routing`: "a frame claim that nobody takes expires, and a replaced document is not asked".
  - Tighten permit event matching: open, now fixed. `human-input-race`: "a Person event that Chrome took before the permit, or of another kind, stays out of the page".
  - A missing revoke report during a button race: open, now fixed. `human-input-race`: "a click is unconfirmed when a Person button raced it and the page does not report back".
  - The cross-site drag rule at the extension's dispatch boundary: open, now fixed. `iframes`: "the extension refuses a drag into or out of a cross-site iframe that reaches it".
- **Focus and blocked-input judgement (tickets 06 and 08).** Verdicts from Phase 6 ticket 04:
  - Focus after clearing: open, now fixed. `navigate-input`: "text goes only into the field that was cleared for it"; `pause`: "a pause after the clearing does not make the field with the focus the right one".
  - Scrollbars and borders: open, now fixed. `input-blocked`: "reports Chrome's HTTP sign-in dialog..." (border) and "a click on a scrollbar is no lost click".
  - Retry wording across batches: open, now fixed. `input-deadline` (unit): "blocked input is safe to retry only if nothing but pointer moves went out before it" and "a timeout after an earlier burst of the same call does not promise that nothing was sent"; `take-over`: "typing that Chrome held up after the click on its field does not say that nothing was sent".
- **Action settlement (ticket 10).** The action-scoped text watcher: partly settled before (text that stays was already left out), now complete. `results`: "waitForText waits for visible text that the action brings, also where the same text was before".
