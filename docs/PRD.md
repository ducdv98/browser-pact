# browser-pact — PRD

Dec 20, 2026 · @Duc

## Overview

We are building browser-pact - The product lets an AI agent (Claude Code, Codex or any MCP client) drive the user’s own Google Chrome, with the user’s logins, without taking the browser away from the user:

- Each task runs in a **Space**: a dedicated Chrome window that one agent owns.
- The person can watch, take over, pause, stop and give control back at any moment.
- No Chromium fork, no remote-debugging port and no TCP listener. A Manifest V3 extension owns the only CDP connection (`chrome.debugger`). A local broker and an MCP server connect it to agents.

**1.0 target:** wire protocol 2, 41 MCP tools, 32 error codes, Chrome 125 or later, Node 24.15 or later, macOS and Linux (X11, Xvfb, GNOME Wayland).

**Product identity.** browser-pact uses these identifiers everywhere:

| Item | Value |
| --- | --- |
| Product name and brand assets | browser-pact; logo, banner and site |
| Extension key and id | Key pair generated in Phase 0 |
| Native messaging host name | `dev.browser_pact.broker` (Chrome host names allow no hyphens) |
| State folder | `~/.browser-pact`, overridden by `BROWSER_PACT_HOME` |
| Environment variables | `BROWSER_PACT_` prefix, e.g. `BROWSER_PACT_ALLOW_PATHS` |
| Update source | Our GitHub repository; its repository id and owner id are pinned in the updater |
| MCP server name | `browser-pact` |

## Users and use cases

| User | What they do |
| --- | --- |
| AI coding agent (Claude Code, Codex, any MCP client) | Calls the MCP tools: opens Spaces, reads pages, acts, hands off to the person, writes repro reports and recordings |
| Developer or QA engineer at the keyboard | Watches Spaces, takes over or pauses, signs in or solves a CAPTCHA on hand-off, gives control back, reads the side panel |
| Person installing the product | Asks their agent to follow INSTALL.md, or installs by hand; loads the unpacked extension once |
| Maintainer | Builds releases; installs update themselves from verified releases |

Core scenarios the product must support end to end:

1. **Test a local or staging app with real logins.** “Open a Space, go to localhost:3000, log in with the test account and check the checkout total.”
2. **Hand-off for things only a person can do.** Login without credentials, CAPTCHA, 2FA, permission prompts and certificate warnings. The agent calls `space_handoff`, the person acts, the agent resumes.
3. **Reproduce a bug and write it up.** `browser_report` builds steps, captured requests, a screenshot per step, API notes with expected vs actual, and a cURL. It exports Markdown and JSON.
4. **Record a bug as video.** `browser_record` exports an HTML player, or MP4 and GIF when ffmpeg is installed.
5. **Run a long flow from one script.** `browser_run` runs a script file with the same real input and checks as the tools.
6. **Several agents at once**, each in its own Space, with no cross-access.
7. **Isolated identity** for untrusted sites: a separate Chrome process with its own profile.

## Functional requirements

The MCP tool names, input schemas (types, defaults, min/max) and server instructions must match the Technical specification exactly (sections MCP tools and Agent instructions). Agents are tuned to those texts. CI checks the tool schemas against the specification.

### FR-1 MCP tools (41)

| Area | Tool | Required behaviour |
| --- | --- | --- |
| Spaces | `spaces_list` | Returns `you` (agent key), agent name, serving browser and every Space: owner, control state, status, tabs |
| Spaces | `spaces_create` | `name` 1–80 chars, unique; optional `url` (no `file:`). Opens an unfocused window at the user’s window size; returns `spaceId`, `tabId` |
| Spaces | `spaces_close` | Closes owned Space and agent tabs; with user-opened tabs it releases instead (`closed: false` + `note`) |
| Spaces | `spaces_switch` | Brings the window forward; `switched: false` when the window manager refuses |
| Spaces | `spaces_rename` | 1–80 chars |
| Control | `space_claim` | Claims a released, unowned or disconnected Space; never one the user took over |
| Control | `space_release` | Gives up ownership, tabs stay |
| Control | `space_handoff` | `reason` ≤ 200 chars shown in the dock as “Need your action”; human input unblocked |
| Control | `space_resume` | Takes back own hand-off; refused while the person has taken over |
| Control | `space_wait_for_control` | Waits up to `timeoutMs` (default 60 s, max 600 s) without claiming; returns `inControl` |
| Control | `space_status` | Status text ≤ 120 chars in dock and overview |
| Control | `space_mark_error` | User-visible failure ≤ 300 chars; keeps the Space |
| Tabs | `browser_tabs` | `list`, `new`, `close` (only own tabs), `select`, `adopt` (user tab in own Space) |
| Tabs | `browser_navigate` | `url` or `reload` (+`ignoreCache`); `waitUntil` load/commit/none; `timeoutMs` ≤ 120 s; `waitFor` selector |
| Tabs | `browser_wait` | All of: `selector`+`state`, `text`, `textGone`, `urlIncludes`, JS `function`, `networkIdleMs`, `load`, `delayMs`; fails at once on `USER_IN_CONTROL` |
| Observe | `browser_snapshot` | Accessibility tree with stable `@refs`, iframes followed; `scope` viewport/full\_page, `maxLines` 50–5000, `root` subtree (“main” special case) |
| Observe | `browser_screenshot` | Viewport, full page or element; png/jpeg/webp; CSS pixels unless `hiDpi`; overlay hidden unless `includeOverlay`; optional guarded `path`, `overwrite`, `inline` |
| Observe | `browser_evaluate` | `expression` or `file` (≤ 1 MB .js/.mjs/.cjs); awaits Promises; `frameId`; not output-filtered |
| Observe | `browser_network` | `list` (filters, `limit` ≤ 400), `get` (headers, body), `clear`; credentials masked |
| Observe | `browser_console` | Console, exceptions with stacks, log entries; `level`, `sinceSeq` |
| Observe | `browser_events` | Raw CDP events for domains enabled via `browser_cdp`; `methodPrefix`, `sinceSeq` |
| Observe | `browser_frames` | Frame tree incl. out-of-process iframes, session ids, `owner` @ref |
| Input | `browser_click` | Real CDP mouse; top-hit check unless `force`; `button`, `clickCount` 1–3, `humanlike`, `label`; reports navigation, popups, dialogs, `disabled`, toggle `state` |
| Input | `browser_hover` | Mouse move over target |
| Input | `browser_type` | Optional target click first; `clear`, `submit`, `slowly`; refuses when focus moved; returns field value or `null`, `receivedBy` |
| Input | `browser_select` | Native `<select>` by value or label, multi-select lists |
| Input | `browser_press` | Playwright key syntax (`ControlOrMeta+a`), `repeat` 1–50 |
| Input | `browser_scroll` | Real wheel at target or viewport centre; waits until scrolling stops |
| Input | `browser_drag` | Pointer drags and native HTML5 drags with the page’s own drag data; returns `kind` |
| Input | `browser_dialog` | Accept or dismiss alert/confirm/prompt |
| Files | `browser_upload` | ≤ 20 absolute paths to a file input or a chooser-opening button; host path rules |
| Files | `browser_downloads` | `list`, `wait`, `save` (guarded path, `overwrite`) |
| Scripts | `browser_run` | Script `file` or inline `script` (≤ 100,000 chars); `args`; `timeoutMs` 1–600 s; `maxSteps` ≤ 5000; script API below |
| Reports | `browser_report` | `start`, `step`, `note`, `update`, `get`, `export` (see FR-6) |
| Recordings | `browser_record` | `start` (`live`, `maxMinutes` ≤ 15), `stop`, `status`, `export` html/mp4/gif (see FR-7) |
| Advanced | `browser_intercept` | Fetch rules: mock (`status`, `body`, `headers`) or `block` by URL glob; applies to cross-site iframes; lifted while the person drives |
| Advanced | `browser_emulate` | Device presets, size, DPR, mobile, UA, touch, colour scheme, offline, `reset`; lifted on human control, re-applied after |
| Advanced | `browser_trace` | `start`/`stop`; page-only categories; saves Chrome trace JSON + metrics |
| Advanced | `browser_debug` | Breakpoints, pause, resume, step, state, evaluate on paused frame |
| Advanced | `browser_cdp` | Any CDP method that passes the policy (FR-9); `sessionId` for OOPIFs; results masked |
| Advanced | `browser_capabilities` | Probes which CDP domains work and whether the input gate is available |

### FR-2 Behaviour shared by the action tools

- **Targets:** `@ref`, CSS, `text=` (case-insensitive contains, exact preferred), `text="…"` (exact), `xpath=`, or `x,y` coordinates. Search order: top document, same-origin iframes, cross-site iframes. Shadow roots included.
- **`snapshot: true`** on click, type, select, press, drag, navigate, wait and run returns a snapshot after the page settles (requests done and DOM quiet 120 ms, max 1.5 s). Skipped with a reason when a dialog is open, the page is loading, the agent was paused, or control changed.
- **`waitForText`** (1–200 chars, `waitTimeoutMs` 100 ms–60 s, default 10 s) counts only text that appears after the action starts.
- **Receipts** list requests the action caused (method, URL, status; telemetry as a count; `requests: false` omits), a modal it opened (what the page does after the receipt comes with the next result), `navigated: "same-document"` for route changes, and URL/title only when changed.
- Input actions on one tab run strictly one after another.
- **Error semantics:** `TIMEOUT` on input means nothing was dispatched (safe to retry) unless the message says “The action ran”. `INPUT_INTERRUPTED` reports how many steps went out. `INPUT_BLOCKED` means Chrome held input back (browser dialog over the tab).

### FR-3 `browser_run` script API

The script is the body of an async function running in a separate Node child process under the Node permission model (no files, no child processes, empty env). Functions: `click`, `type`, `fill`, `select`, `press`, `hover`, `scroll`, `drag`, `upload`, `dialog`, `navigate`, `reload`, `wait`, `sleep`, `snapshot`, `url`, `evaluate`, `assert`, `log`, `console.log`, `args`, `step`. Errors are thrown into the script with `e.code`. `USER_IN_CONTROL`, `STOPPED` and `SPACE_CLOSED` kill the script at once and cannot be caught. A failed run returns the step, script line and a page snapshot.

### FR-4 Control model

- States: `AGENT_CONTROL`, `AGENT_PAUSED`, `USER_CONTROL` (reasons: unclaimed, takeover, handoff, released, agent-disconnected), `STOPPED`.
- Every agent command passes a gate at the head of its Space’s FIFO queue: run, wait while paused (120 s, then `AGENT_PAUSED_TIMEOUT`), or refuse.
- Take over, hand-off, stop and disconnect reject queued commands, lift request interception and lift device emulation.
- Every queued command has a 45 s deadline (callers may raise it to 300 s).

### FR-5 Human-facing UI

| Surface | Must provide |
| --- | --- |
| In-page overlay (closed Shadow DOM, top layer, every frame) | Input shield, edge light (red, amber when paused), agent cursor with action label, dot-field with ripples (WebGL with 2D fallback, reduced-motion support), dock |
| Dock | Take over, pause, resume, stop, give back, open side panel; draggable grip; tucks into a tab at the left or right edge; position persists; REC mark while recording; ignores untrusted clicks |
| Spaces overview (extension page) | Live 16:10 preview cards in stable order, state and owner, New Space card (`N`), assign agent, Saved Spaces with Restore and Forget, broker and update status, light/dark theme, “Notify me” desktop notification switch (off by default) |
| Side panel | Repro tab (steps, requests, compared values, cause; Copy bug report; Save as evidence), Network tab (filters, details), Console tab, controls, recording timer and Stop recording |
| Toolbar icon | Opens the overview (no popup); badge `!` when a Space needs the person, else `REC` while recording, else the number of Spaces with an agent driving |
| Hotkeys | `Alt+Shift+E` take over / give back, `Alt+Shift+S` overview, `Alt+Shift+R` side panel |
| Chrome debugging infobar | Pressing Cancel counts as Take over |

### FR-6 Repro reports

`step` closes the previous step with the requests it caused (pages, API calls, writes and failures listed; images, scripts and styles counted; identical GETs collapsed with a count) and a screenshot. `note` by `requestId` adds purpose, expected-vs-actual fields and makes it a key request with body and a cURL (cookie placeholder). Facts (captured) and claims (agent text, hypothesis) are labelled apart. `export` writes `report.md`, `report.json` and one PNG per step to `~/.browser-pact/reports/<time>-<title>/` or a guarded folder.

### FR-7 Recordings

Screencast frames while the dock, dot field and edge light are hidden. `live` keeps the real cursor; `live: false` draws a cursor and click rings at export. Captions come from a report on the same tab. Export `html` is a self-contained player (frames ≤ 60 MB embedded) with step marks, speeds, skip-idle and WebM save; `mp4`/`gif` render in headless Chrome and need ffmpeg (`FFMPEG_MISSING` otherwise; never auto-install). Auto-stop after 5 min (max 15) or 400 MB; kept 7 days.

### FR-8 Spaces lifecycle and recovery

- Tabs carry `openedBy` and `managed`. Popups from a managed tab join automatically. Agents never close user tabs.
- Closing the last agent tab ends the Space (`SPACE_CLOSED`).
- A checkpoint in `chrome.storage.local` (ids, names, masked http(s) URLs, tab order, reclaim verifiers; no page data) survives worker and Chrome restarts.
- After any restart all Spaces come back released. Only the original MCP process (reconnect secret verified by the broker) may reclaim; otherwise the person assigns. Saved Spaces stay dormant for 7 days.
- Tab groups are off by default (`useTabGroups` storage flag).

### FR-9 Security requirements

- Unix socket only, directory 0700, socket 0600; 256-bit token in the first message, constant-time compare, unauthenticated sockets dropped after 5 s.
- The broker stamps each request with the connection’s agent key; per-Space, per-tab ownership enforced in the extension.
- CDP deny-list, known-methods allow-list (every method from Chrome 125 to the pinned protocol), site scope for origin-naming methods, page-only trace categories.
- No local files for agents: `file:` URLs refused everywhere; a tab that shows a local file returns `LOCAL_FILE`.
- Host path rules for every file tool; `BROWSER_PACT_ALLOW_PATHS` opt-out only through the MCP config.
- Credentials masked in `browser_network`, `browser_events` and `browser_cdp` results.
- Logs record tool, duration and outcome only, never arguments or page data.

### FR-10 Install, doctor and updates

- `install:host` installs a release layout under the state folder, registers the native host for chrome/brave/edge/chromium or `--host-dir`, writes `.mcp.json`; `--dev` keeps the dev layout; `--uninstall`.
- `doctor` checks the install; every failed check says what to do next.
- `isolated-chrome.mjs <name>` starts a separate Chrome process with its own profile and broker.
- Auto-update: daily check of our GitHub releases, Sigstore provenance verification against a pinned trust root, apply only when no agent holds a Space, watchdog rollback after 60 s, `{"autoUpdate": false}` to turn off.
- GNOME Wayland focus guard (`gsettings focus-new-windows strict` for ≤ 3 s while a Space opens), off via `{"gnomeFocusGuard": false}`.

### FR-11 Supporting assets

The test site (`test-site/`), the Fernway demo shop with its four bugs (`demo/shop`), the benchmark harness (`bench/`), INSTALL.md written for agents, and the product site (`site/`).

## Non-functional requirements

| Area | Requirement |
| --- | --- |
| Platforms | macOS; Linux on X11, Xvfb and GNOME Wayland (mutter). No Windows |
| Browsers | Chrome 125+ stable and Brave stable tested; Edge and Chromium supported, untested. Firefox and Safari out (no `chrome.debugger`) |
| Runtime | Node `^24.15.0 \|\| >=26`; ES modules, TypeScript run by Node type stripping |
| Dependencies | Runtime: `@modelcontextprotocol/sdk`, `zod` 4, `@sigstore/verify`, `@sigstore/bundle`, `@sigstore/protobuf-specs`. Dev: TypeScript, esbuild, `@types/chrome`, `@types/node`. No UI framework |
| Latency (bench) | Per-call overhead 0.75 ms; click 60 ms; navigating click 110 ms; wait 73 ms; snapshot 14 ms; type 60 ms; screenshot 75 ms |
| Input isolation | 0 of 10,000+ human clicks land during a 120-event agent typing burst; all 60 agent keystrokes land |
| Timeouts | Queue deadline 45 s (max 300 s); paused wait 120 s; unauthenticated socket 5 s; tab close detected under 3 s; content-script fail-open heartbeat 2 s |
| Failure mode | Every refusal carries one of 32 stable error codes; nothing fails silently; the shield fails open when the extension dies |
| Privacy | No telemetry. Only outbound traffic: the updater’s GitHub calls, with no token and nothing about the user |
| Files on disk | State folder 0700, files 0600; reports, recordings and captures owner-only; recordings kept 7 days |
| Logs | Broker: connection events, token redacted. MCP: `logs/mcp-<pid>.log` with time, agent, tool, ms, outcome |
| Compatibility | Broker accepts protocol N and N−1 (min raised by a release’s `manifest.json`); MCP server shows a one-time notice when the broker is newer |
| Accessibility | Overview and dock work by keyboard (Enter opens a card, `N` new Space); reduced motion respected |

**Configuration surface**:

| Setting | Where | Effect |
| --- | --- | --- |
| `BROWSER_PACT_HOME` | MCP env, broker launcher | State folder location |
| `BROWSER_PACT_AGENT_NAME` | MCP env | Agent name shown in the dock and overview (default `claude-code-<pid>`) |
| `BROWSER_PACT_ALLOW_PATHS` | MCP env | Folders exempt from the home dot-folder rules |
| `autoUpdate` | `settings.json` | `false` turns updates off |
| `gnomeFocusGuard` | `settings.json` | `false` turns the GNOME guard off |
| `useTabGroups` | extension storage | Puts Space tabs in a tab group |
| `E2E_*` ports and timeouts | test env | Test-site ports 8765–8768, Chrome start 30 s |

## Acceptance criteria and scope

1.0 is proven by the automated test suite, not by manual review. The release candidate is accepted when all of these hold; release 1.0 follows a private beta (Roadmap Phase 7). On 2026-12-27 the owner waived this for 1.0.0 (Roadmap):

- [ ] All 77 unit test files pass.
- [ ] All 53 end-to-end test files (`tests/e2e/*.test.ts`) pass against our extension, broker and MCP server on macOS, Linux headless, Xvfb + openbox and GNOME Wayland.
- [ ] The input-race measure holds: no human click lands during an agent burst.
- [ ] The agent benchmark (`bench/agent.ts`) completes 10/10 checkpoints, with wall time within 20% of the performance targets in the Technical specification, measured on the benchmark machine.
- [ ] A release built, attested and published from our repository installs, auto-updates to the next version and rolls back a broken one.
- [ ] Doctor passes on a fresh macOS and a fresh Ubuntu machine after following INSTALL.md.

**Out of scope for 1.0**: Windows, Firefox and Safari, hiding automation from sites, bypassing certificate errors, `Profiler`/`HeapProfiler`, cross-site iframes nested in cross-site iframes, 3D-transformed iframe input, restoring history or form contents after a Chrome restart.

**Deferred to after 1.0:** new features beyond this PRD. They start only after release 1.0, so the 1.0 suite stays a clean baseline.
