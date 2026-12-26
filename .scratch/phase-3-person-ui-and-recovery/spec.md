# Phase 3 — Person UI and recovery

Status: resolved

Source: Roadmap, Phase 3 (exit gate G3). Builds on the PRD, the Architecture design and the Technical specification (frozen for 1.0), and on Phase 2 (G2), which left the Automation engine, the Input gate, screenshot and preview capture, the Shield, a basic Dock and a minimal checkpoint in place.

## Phase dates

- Started 2026-12-20 (first ticket claimed); ended 2026-12-20 (G3 closed locally).
- **G3 holds on the whole hosted CI matrix** (runs 51857330512, 51862107612 and 51870816380 on c5c37ab, 2026-12-26, no retry of a test: Linux x64 (headless, xvfb, openbox, Wayland), Linux arm64, macOS, and Brave on Linux and macOS). Before that, on the day it was closed: `check:g3` passes locally (headless); the G3 e2e files also passed under the openbox display mode, and headless and xvfb were checked with targeted reruns.

## Problem Statement

A Person can now be locked out of a page without being able to see what the Agent is doing. The Shield blocks input and the basic Dock has buttons, but there is no agent cursor, no edge light and no dot field, so the Person cannot tell where the Agent is or what it just did. There is no Overview, so the only way to see all Spaces, take one over, hand it to another Agent or stop it is the Dock of one Space. The toolbar icon opens a placeholder page and shows no badge. A hand-off from an Agent goes unnoticed if the Person is in another window. The Dock cannot be moved out of the way and forgets where it was.

Recovery is also incomplete. After a service worker restart a Space is only adopted if its window still exists. After an extension reload or a new Chrome run, Spaces vanish: there are no Saved Spaces to restore, reclaim or forget, no epoch to tell one browser run from the next, and no rule for when an original Agent may take its Space back. A Person who restarts Chrome in the middle of a task loses the whole task.

## Solution

Phase 3 builds everything the Person sees and everything that brings Spaces back, and ends at gate G3:

- Overlay visuals: edge light (red while the Agent drives, amber while paused), the agent cursor with its action label, and the dot field (WebGL with a Canvas 2D fallback) with trail, click ripples and ambient waves. Only the top frame draws.
- Dock: drag by the grip, tuck against the left or right edge, persisted position through a validated background message.
- Overview: a page listing every Space with live previews, state labels, filters, card actions, New Space, Saved Spaces and an empty state, in light and dark themes.
- Toolbar icon opens the Overview and shows a badge; hotkeys `Alt+Shift+E` (take over or give back) and `Alt+Shift+S` (open the Overview).
- Hand-off notifications: an opt-in desktop notification with the reason only; clicking it focuses that Space's window.
- Checkpoint, restore and reclaim: the full checkpoint with epoch, dormant (Saved) Spaces, Restore, Forget, 7-day expiry, and reclaim by the original Agent only with a matching proof, or Assign by the Person from the Overview.

G3 holds when the e2e files `overview`, `overview-theme`, `dock-persistence`, `agent-field`, `handoff-notice` and `restore-spaces` pass on the whole CI matrix, with the G1 and G2 gates still green. The unit files `space-recovery` and `recovery-*` pass as well.

## User Stories

### Seeing the Agent

1. As a Person, I want a soft red light around the page edge while the Agent drives, so that I know at a glance the page is not mine right now.
2. As a Person, I want the edge light to turn amber when the Agent is paused, so that I can tell paused from driving without reading the Dock.
3. As a Person, I want no edge light when I have control, so that my own browsing looks normal.
4. As a Person, I want an agent cursor that follows where the Agent is pointing, so that I can see what it is about to click.
5. As a Person, I want the cursor to move smoothly and bob slightly when idle, so that it feels alive rather than jumping.
6. As a Person, I want a short label next to the cursor naming the action ("Clicking", "Typing"), so that I understand what the Agent is doing.
7. As a Person, I want the label to fade after a moment, so that it does not cover the page.
8. As a Person, I want a dot field that lights up along the cursor trail, so that the Agent's movement is easy to follow across a busy page.
9. As a Person, I want a ripple when the Agent presses the mouse, so that I can see exactly where a click landed.
10. As a Person, I want soft ambient waves in the dot field even before the Agent acts, so that I can tell an Agent is attached and waiting.
11. As a Person, I want the dots to stay faintly visible on both dark and light pages, so that the field neither disappears nor drowns the page.
12. As a Person, I want the field to freeze and turn amber when the Agent is paused, so that pause is visible in the page itself.
13. As a Person, I want the field to fade to a cleared canvas when I take over, so that nothing implies the Agent is still acting.
14. As a Person who prefers reduced motion, I want a static field without trails or ripples, so that the page does not move against my settings.
15. As a Person who changes the reduced-motion setting while a page is open, I want the field to follow the change without a reload, so that the preference works immediately.
16. As a Person, I want a hidden, paused or settled field to cost no frames, so that watching an idle Agent does not drain my battery.
17. As a Person on a machine without WebGL, I want the field to fall back to 2D drawing, so that I still see it.
18. As a Person, I want only the top frame to draw the cursor and field, so that iframes do not show duplicate cursors.
19. As a Person, I want the overlay to stay on top of page content such as a modal dialog or fullscreen element, so that the Dock and cursor are never hidden by the page.
20. As an Agent, I want the cursor, label and field to cause no clicks, focus or page events, so that visuals never change what the page does.

### The Dock

21. As a Person, I want to drag the Dock by its grip, so that I can move it off the part of the page I need.
22. As a Person, I want the Dock to remember its position after a reload, navigation, new tab or browser restart, so that I do not drag it again every time.
23. As a Person, I want the saved position validated and kept inside the viewport, so that a smaller window never hides the Dock off screen.
24. As a Person, I want the Dock to tuck into a small tab when dragged against the left or right edge, so that it stops covering the page.
25. As a Person, I want to click the tab to bring the Dock back, so that tucking is never a trap.
26. As a Person, I want the Dock never to tuck while the Agent is waiting for me (hand-off), so that I cannot miss a request for help.
27. As a Person, I want Dock buttons to act only on my real clicks, so that a page script cannot press Take over, Give back or Stop.
28. As a Person, I want a short swap animation when the Dock changes state, so that I notice the change.
29. As a Person, I want the Dock lines and buttons per control state exactly as the specification table, so that every state tells me what I can do.
30. As a Person, I want the Dock to show an Agent label with a neutral monogram, so that I know which Agent client is acting.
31. As a Person, I want a "Task failed" Dock with a Dismiss button when the Agent marks an error, so that I see the failure and can clear it.
32. As a page author, I want the Dock position stored only through a background message, so that a page can never read or write the Person's preferences.

### The Overview

33. As a Person, I want to open the Overview from the toolbar icon, so that I can see every Space in one place.
34. As a Person, I want the toolbar icon to work even while page input is gated, so that I always have a way out.
35. As a Person, I want the Overview never to open inside a Space window, so that my tab there is not counted as the Person's and does not stop the Agent closing its Space.
36. As a Person, I want an already open Overview outside the Spaces to be focused instead of duplicated, so that I never end up with many Overview tabs.
37. As a Person whose every window is a Space, I want the Overview to open in a new window, so that it still has somewhere to open.
38. As a Person, I want `Alt+Shift+S` to open the Overview, so that I can reach it from the keyboard.
39. As a Person, I want one card per Space in stable order (oldest first), so that cards do not jump around while I look at them.
40. As a Person, I want each card to show a live preview of the Space, so that I can see what the Agent is doing without opening the window.
41. As a Person, I want previews refreshed every 2.5 seconds and updated in place, so that cards stay current without flicker or lost focus.
42. As a Person, I want the grid to use fewer columns when the window is narrower, so that cards remain readable.
43. As a Person, I want each card to show the Agent identity, state label, last line, address and time since activity, so that I can judge a Space quickly.
44. As a Person, I want the address shown as host and path only, so that tokens in a query or fragment are never displayed.
45. As a Person, I want one click or Enter on a card to open that Space's window, so that jumping to a Space is quick.
46. As a Person, I want each state label, last line and primary action as in the specification table, so that the right action is always one click away.
47. As a Person, I want the filters All, Needs you and Paused with counts, so that I can find Spaces that want me.
48. As a Person, I want "Needs you" to include hand-offs and failures, so that anything blocked on me is in one list.
49. As a Person, I want a Pause icon beside Take over on a driving Space, so that I can stop an Agent briefly without taking the page.
50. As a Person, I want "Hand back to agent" on a Space I took over or one waiting on me, so that I can return control from the Overview.
51. As a Person, I want to rename a Space from its card menu, so that I can tell tasks apart.
52. As a Person, I want to assign a connected Agent to an unowned or restored Space, so that a Space left without an owner can continue its task.
53. As a Person, I want to open the side panel for a Space from the card menu, so that I can see its detail.
54. As a Person, I want "Stop agent, keep window" in the card menu, so that I can end the task and keep the pages.
55. As a Person, I want "Stop and close Space" to ask "Stop the task and close this Space?" first, so that I never close a window by accident.
56. As a Person, I want a details item showing the raw Agent name and key, so that I can tell two Agents apart when their labels match.
57. As a Person, I want a New Space card and the `N` key to create a focused Space that starts as `USER_CONTROL(unclaimed)`, so that I can start a task myself and assign it later.
58. As a Person, I want the header to show whether the Broker is connected, which browser serves Agents and the update status, so that I can see why Agents are not connecting.
59. As a Person, I want an empty state with example prompts, so that I know how to start when no Space exists.
60. As a Person, I want the Overview in light and dark themes that follow my system, so that it matches my other windows.
61. As a Person, I want theme changes to apply live, so that switching system theme needs no reload.
62. As a Person, I want Overview buttons that act only on my real clicks, so that no page can drive them.
63. As a Person, I want the Overview to survive a service worker restart and reconnect to the current state, so that it never shows stale control states.

### Toolbar icon, badge and hotkeys

64. As a Person, I want a badge with `!` in amber when any Space needs me, so that I notice a hand-off from another window.
65. As a Person, I want `REC` in red on the badge while a recording runs and nothing needs me, so that I know something is being recorded.
66. As a Person, I want the badge to show the number of Spaces with an Agent driving otherwise, so that I know how many Agents are active.
67. As a Person, I want no badge when no Space is active, so that the icon is quiet when idle.
68. As a Person, I want `Alt+Shift+E` to take over the Space I am looking at and to give it back, so that I can reach control without the mouse.
69. As a Person, I want the hotkey to do nothing in a window that is not a Space, so that it never changes another Space by accident.
70. As a Person, I want Chrome's own "debugging this browser" Cancel button to count as Take over, so that every way out leads to the same safe state.

### Hand-off notifications

71. As a Person, I want the "Notify me" switch off by default, so that nothing notifies me until I choose.
72. As a Person, I want turning "Notify me" on to request the notifications permission at that moment, so that I am asked only when it matters.
73. As a Person, I want a desktop notification when an Agent hands off, so that I know to come back even from another app.
74. As a Person, I want the notification to show the reason only, so that no page content or secret appears on my desktop.
75. As a Person, I want clicking the notification to focus that Space's window, so that I land where I am needed.
76. As a Person, I want no notification if I decline the permission, and the switch to show it is off, so that the UI never claims something it cannot do.
77. As a Person, I want no second notification for the same hand-off, so that a repeated state push does not spam me.
78. As an Agent, I want a hand-off to work the same with notifications off, so that the Dock and Overview carry the request without extra setup.

### Checkpoint and recovery

79. As a Person, I want my Spaces to survive a service worker restart, so that a browser housekeeping event never loses an Agent's work.
80. As a Person, I want a recovered Space to start as `USER_CONTROL(released)` with the Shield off, so that I am never locked out after a restart.
81. As a Person, I want the extension reloaded during a Chrome run to adopt a Space only if its window and every saved tab id still exist with the same masked URL, so that a changed window is never silently trusted.
82. As a Person, I want a Space that fails that check to become a Saved Space, so that nothing is lost when adoption is unsafe.
83. As a Person, I want every Space from an earlier Chrome run to become a Saved Space with no window opened, so that restarting Chrome does not flood my screen.
84. As a Person, I want Saved Spaces listed with name and tab count, so that I can pick which to bring back.
85. As a Person, I want Restore to open a Saved Space in a new window with tab order, active tab, name, who opened each tab and managed state kept, so that the task looks as I left it.
86. As a Person, I want a page Chrome refuses to open to be restored as blank, so that one bad tab never blocks the rest.
87. As a Person, I want Forget to remove a Saved Space, so that I can clear tasks I no longer need.
88. As a Person, I want Saved Spaces to expire after 7 days, so that old tasks do not pile up.
89. As a Person, I want only `http(s)` pages restored after a Chrome restart, so that a saved `file:`, `data:` or `chrome:` page is never reopened.
90. As a Person, I want tokens, passwords and keys masked in saved URLs, so that the checkpoint holds no secrets.
91. As a Person, I want no titles, cookies, page storage, screenshots, network data, reports or recordings in the checkpoint, so that saving a Space leaks nothing.
92. As a Person, I want the checkpoint readable only by trusted extension contexts, so that no page or other extension can read it.
93. As a Person, I want a damaged checkpoint to drop only the bad Space or tab, so that one corrupt entry does not lose everything.
94. As a Person, I want a recovery failure never to keep the Broker link closed, so that Agents can still connect after a bad restore.
95. As an Agent, I want old debugger attachments detached before the Broker link opens, so that a restart leaves no stale breakpoints, interception, emulation or input gate.
96. As an Agent, I want lifecycle events during recovery queued and replayed before the link opens, so that no tab change is lost in between.
97. As an Agent, I want `space_claim` after a reconnect to succeed only if my agent key and proof both match the reclaim record, so that only the original process takes the Space back.
98. As an Agent, I want a different process, even with the same name or a copied public key, to get `NOT_OWNER`, so that Spaces cannot be hijacked.
99. As an Agent, I want a Space that was taken over, paused or stopped to carry no reclaim record, so that I cannot take back what the Person held.
100. As an Agent whose Space was under me at save time (control or hand-off), I want a reclaim record kept with my proof, so that I can continue after a restart.
101. As a Person, I want Assign in the Overview to replace the reclaim record with the chosen connection's proof, so that the Agent I chose is the only one who may claim.
102. As a Person, I want a clear error if the Broker is too old to send proofs, so that I know to update instead of seeing a silent failure.
103. As a Person, I want browser-pact never to match tabs by URL when Chrome reopens old windows, so that "Continue where you left off" tabs stay mine.
104. As a Person, I want a dormant Space to reopen when its original process reconnects with a matching proof, so that a long task resumes without my clicking.
105. As an Agent, I want recordings stopped and finalised, pending starts cancelled, reports frozen and engine state (refs, captured state, interception rules) dropped when the browser connection is lost, so that nothing refers to a dead browser.

### Gate

106. As the maintainer, I want the G3 e2e and unit files to fail only for missing features and never for harness errors before the features are built, so that tests-first stays honest.
107. As the maintainer, I want a `check:g3` command requiring the G3 files and the G1 and G2 gates to pass, so that Phase 3 closes on evidence.
108. As the maintainer, I want the Phase 3 dates and verification state recorded, so that later phases can be estimated.

## Implementation Decisions

- **Overlay visuals** extend the existing overlay with the edge, field and cursor layers in the order of the Technical specification (edge, blocker, field, cursor, Dock). Only the blocker and Dock take pointer events; edge, field and cursor have none. The Phase 2 relay of cursor coordinates and labels to the top frame is the only input to the cursor and field; no new engine-side API is needed.
- **Agent field renderer** is a self-contained module with a WebGL path and a Canvas 2D fallback behind one interface (position, press, state, reduced motion, visibility). It uses the numbers in the specification (critically damped spring ω = 16 rad/s, 2.5 px idle bob, 2.6 s label fade, 8 px grid, up to 15 trail samples, `(1 − d²)²` falloff, 55 ms tip lag, 260 ms decay, 200 px/s ripple, ambient 30 fps cap). Settled paused, reduced-motion and hidden states request no frames.
- **State follows the service worker.** The UI never changes ownership on its own. Overlay and Overview receive control state pushes from the service worker, and every Person action is a background message that goes through the existing control state machine (take over, give back, pause, resume, stop, assign, rename, close). No new control transitions are added.
- **Dock persistence** adds a validated Dock preference saved and loaded through background messages. The overlay has no direct storage access. Position is clamped to the viewport on load and resize. Tucked state is stored with the side; it is overridden while a hand-off waits.
- **Overview** is an extension page with its own bundle. It reads a Space list and pushes from the service worker, renders cards by in-place updates keyed on Space id, and requests previews from the existing preview capture path at 2.5 s. State labels, last lines and primary actions are a single table-driven mapping from Space summary to card model, kept free of DOM so it can be unit tested. Light and dark themes use CSS custom properties and the system preference.
- **Overview opening rules** live in the service worker: reuse an open Overview outside Spaces; else open in the last focused normal non-Space window; else a new window. The toolbar icon has no popup and an action click handler does this. `Alt+Shift+S` calls the same function.
- **Badge** is a pure function from the Space list and recording state to text and colour (`!` amber, then `REC` red, then a count, else empty), recomputed on every control or recording change.
- **Hotkeys**: `toggle-control` acts on the Space of the focused window and does nothing outside a Space; `open-overview` is added to the manifest commands. The Chrome "debugging" bar Cancel keeps mapping to Take over.
- **Hand-off notice** is a service worker module. `notifications` is an optional permission requested only when the Person turns "Notify me" on from the Overview. The setting is stored through the same trusted storage path as other preferences. A notification is sent once per hand-off (keyed on Space and hand-off instance) with the reason only. A click focuses the Space's window.
- **Checkpoint** is extended to the full model: `epoch` kept in session storage, `nextSpaceId`, saved Spaces with `windowId` nullable, `createdBy`, `createdAt`, reclaim record, tabs and `dormantSince`. Only `http(s)` and `about:blank` URLs are kept, other schemes saved as `about:blank`, credential parameters masked with the same rules as network results. Read-back validates entry by entry. This replaces the minimal Phase 1/2 checkpoint (including its `personHeld` flag, which becomes a reclaim of `{null, null}` as specified).
- **Recovery** is one module with a small decision function: given saved Spaces, live windows and tabs, the stored epoch and the current epoch, it returns for each Space adopt, dormant or drop. This function is pure and carries the unit tests. Side effects (detaching debuggers, registering Spaces, replaying queued events before opening the Broker link) wrap it.
- **Dormant Spaces and Restore** are held in the registry without a window. Restore opens a new window with tabs in saved order, applies the active tab and metadata, and opens refused pages blank. Dormant Spaces expire at 7 days, checked on startup and on an alarm. Forget removes immediately.
- **Reclaim and Assign** use the existing `mayReclaim` rule (agent key and proof both match). A reconnecting Agent never claims automatically. Assign replaces the reclaim record with the chosen connection's proof; an old Broker that sends no proofs produces `UNAUTHORIZED` with the fixed message.
- **Agent restart effects on Overview**: while the service worker restarts, the Overview shows a reconnecting state and rebuilds from the next push.
- **Wire changes** are additive: Overview list and push messages, Dock preference messages, preview request, restore, forget, assign, rename and notification setting messages between extension pages and the service worker. No change to MCP tool schemas; `npm run check:tool-schemas` stays green.
- **Security**: the Overview and Dock act only on trusted clicks; the checkpoint is `TRUSTED_CONTEXTS` only; Overview addresses are host and path only; notifications carry the reason only; no new host permissions.
- **Not recorded in the codebase as comparisons.** Documents and code describe behaviour on its own terms.

## Testing Decisions

- A good test checks external behaviour through the highest seam: what the Person sees and can do in the real browser (pixels of the edge, cursor position, cards, badge text, notifications, restored windows) and what an MCP client sees afterwards. It does not test private helpers, call order or CSS class names beyond stable test hooks. Tests are never loosened to get green; the Technical specification wins on any disagreement.
- **Seams** (all existing; no new seams):
  1. **E2E through the harness**: real Chrome, the built extension, the real Broker and MCP server, the Person simulated by trusted events, against the test site. This carries the whole G3 list.
  2. **Unit at pure module interfaces** for logic e2e cannot isolate cheaply: the recovery decision (adopt, dormant, drop), checkpoint validation and URL masking, reclaim and Assign rules, dormant expiry, the Space-to-card mapping, the badge function, Dock position clamping and tuck rules, and field state and spring maths.
- **G3 e2e files**: `overview` (cards, previews, filters, actions, New Space, Saved Spaces, close confirmation, opening rules), `overview-theme` (light and dark, live switch), `dock-persistence` (drag, persistence across reload and navigation, tuck, untuck, no tuck on hand-off), `agent-field` (edge colour per state, cursor follows relayed coordinates, ripple on press, pause and take-over visuals, reduced motion, top frame only), `handoff-notice` (switch default off, permission, one notification per hand-off, reason only, click focuses the window), `restore-spaces` (service worker restart, extension reload, Chrome restart to dormant, Restore, Forget, reclaim proofs including a different process refused).
- **Unit files** to add: `space-recovery`, plus `recovery-*` for checkpoint validation, reclaim and Assign, and dormant expiry, and units for the card mapping, badge and Dock rules.
- **Tests first** (Roadmap rule): the first ticket writes the G3 e2e and unit files and any new test-site pages they need (a page that makes WebGL unavailable, a page with a modal dialog and fullscreen element, a page with a smaller viewport). They must fail only for missing features. `check:g0` classifies G3 files like G1 and G2, and a `check:g3` command requires G3 plus the G1 and G2 gates.
- **Flakiness**: the Linux window and focus risk stays; use the existing retry-once with flaky reporting. Visual checks read overlay state through stable test hooks or compare sampled pixels with tolerance; they never rely on exact antialiasing.
- **Prior art**: the Phase 1 and Phase 2 e2e and unit files; the harness, the trusted-event helper for the Person, the tool helpers; the existing dock, focus and drag path unit tests; `node --test` on TypeScript by type stripping.

## Out of Scope

- `browser_run`, `browser_report`, `browser_record`, the side panel contents, the recording player and the demo shop (Phase 4). The badge `REC` state and the Dock hiding while recording are wired to a recording flag but nothing sets it until Phase 4. The card menu entry that opens the side panel opens the Phase 1 placeholder page until Phase 4.
- Installer, doctor, release build, updater, focus guard (Phase 5). The Overview shows update status from what the Broker already reports and works with none.
- Brave and full CI tier coverage, benchmark, manual scripts and documents (Phase 6).
- Any feature beyond the 1.0 PRD, including per-site Overview settings and multi-profile support.
- Restoring history, form contents, cookies or page state after a Chrome restart.

## Further Notes

- Before starting, run the real standards and spec review of the Phase 2 diff and check the hosted CI matrix for G2, which are both still open. Phase 3 relies on G2's capture and relay paths.
- Phases 3 and 5 can run in parallel; this spec does not depend on Phase 5.
- Suggested ticket order: G3 tests, test-site pages and `check:g3` first; checkpoint model, epoch and recovery decision function; dormant Spaces, Restore, Forget and expiry; reclaim and Assign; Dock persistence and tuck; edge light and agent field (2D first, then WebGL); cursor and label; Overview shell, card mapping and theme; Overview actions, New Space and Saved Spaces; toolbar icon, badge and hotkeys; hand-off notice; G3 gate.
- Risks: MV3 service worker restarts during recovery must leave the Shield off and the Broker link able to open; WebGL availability differs in headless and CI; preview refresh at 2.5 s across many Spaces must not slow the Agent's own captures.
- Record start and end dates of this phase. After G3 estimate the rest from Phases 0 to 3.
