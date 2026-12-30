# browser-pact — Architecture design

Dec 20, 2026 · @Duc

## System overview

The system has three processes and one extension. The extension’s service worker is the single authority: it owns the windows, the UI and the only CDP connection, and it checks Space ownership and control state before any agent command reaches a tab.

*Diagram: The extension is the single authority: every agent command passes through it (system components and links*

Read the diagram top down for an agent command and bottom up for an action by the person. MCP tools use the browser-driver interface. Its Chrome implementation issues CDP commands. The broker only authenticates and forwards. The service worker decides whether a command may run.

**Why the extension owns CDP**: it works in the everyday Chrome without flags or a debugging port; one process owns tabs, UI and CDP, so ownership checks cannot be bypassed; and nothing listens on the network. The cost: Chrome’s “is debugging this browser” bar, and no `Profiler`, `HeapProfiler`, `Browser.*` or `Target.getTargets`. `browser_trace` covers performance work instead.

**Stack:** TypeScript on Node 24 (type stripping, no build step for Node code in development), esbuild bundles for the extension and the release, MV3 extension with no UI framework, official MCP TypeScript SDK, zod 4 schemas, sigstore-js for update verification.

## Modules and file layout


| Component | Files | Responsibility |
| --- | --- | --- |
| MCP server | `mcp/server.ts` | Tool registry, zod schemas, instructions, `act()` wrapper (waitForText, requests, modal, snapshot), per-call log, update notice |
| Browser driver | `mcp/browser-driver.ts`, `mcp/chrome/driver.ts` | Element resolution, Snapshots and input, screenshots, page events, network and console, interception, emulation, frames, uploads, downloads and dialogs |
| Chrome-only tools | `mcp/advanced-tools.ts`, `mcp/record-tool.ts` | Raw CDP, tracing, debugging, raw events and recording |
| Script runner | `mcp/run.ts`, `mcp/run-worker.ts` | `browser_run`: child Node process under the permission model, JSON lines over stdout, hard-stop kill |
| Reports | `mcp/report.ts` | Report steps, request grouping, notes, Markdown/JSON/PNG export, cURL |
| Recordings | `mcp/recorder.ts`, `mcp/recording-player.html` | Screencast frames, retention, HTML player export, ffmpeg MP4/GIF via headless Chrome |
| Guards | `mcp/path-guard.ts`, `mcp/host-file.ts`, `mcp/redact.ts`, `shared/local-url.ts` | Host file rules, saves within them, credential masking, local-URL detection |
| Helpers | `mcp/keys.ts`, `mcp/snapshot.ts`, `mcp/input-error.ts`, `mcp/navigation-error.ts`, `mcp/update-notice.ts` | Key chords, snapshot formatting, error wording |
| Broker client | `mcp/broker-client.ts` | Socket connect, hello with token, agent key, reconnect secret, request ids, events, reconnect |
| Broker | `broker/broker.ts`, `native-io.ts`, `paths.ts`, `browser.ts` | Native messaging host: length-prefixed stdio to the extension, token-authenticated unix socket to MCP servers, agent-key stamping, proofs |
| Updater | `broker/updater.ts`, `update-verify.ts`, `tar.ts`, `layout.ts`, `release.ts`, `prepare.ts`, `recover.mjs`, `sigstore-trusted-root.json` | Daily check, download, Sigstore verify, unpack, wait-for-idle, switch, watchdog rollback |
| Focus guard | `broker/focus-guard.ts` | GNOME Wayland `gsettings` lease and repair |
| Shared | `shared/protocol.ts`, `control.ts`, `executor.ts`, `focus.ts`, `input-blocked.ts`, `version.ts` | Wire types, error codes, state machine, FIFO executor, focus checks, version |
| Service worker | `extension/src/background/main.ts` + its modules | Authority: Spaces, ownership, gate, CDP policy (`cdp-policy.ts`, `cdp-known-methods.ts`), debugger sessions, input permits and deadlines, frame routing, panel hub, handoff notice, recovery, tab commit |
| Content scripts | `extension/src/content/overlay.ts`, `agent-field.ts`, `agent-gl.ts`, `frame-input.ts` | Shield, dock, cursor, dot field (WebGL/2D), per-frame permits |
| Extension pages | `overview/`, `panel/`, `ui/identity.ts` | Spaces overview, side panel (the toolbar icon has no popup) |
| Scripts | `scripts/build.mjs`, `build-release.mjs`, `install.mjs`, `doctor.ts`, `isolated-chrome.mjs`, `verify-release.mjs`, `smoke-release.mjs`, `cdp-protocol-diff.mjs`, `e2e-ci.mjs`, `e2e-shard.mjs` | Build, install, diagnostics, release, CI helpers |
| Test fixtures | `test-site/`, `demo/shop/`, `tests/fixtures/` | Local pages for e2e; demo shop with bugs |

**Build outputs.** esbuild bundles the background, overlay, overview and panel into `dist/extension` for Chrome and `dist/extension-firefox` for Firefox. The release build produces `broker.mjs`, `mcp/server.mjs`, `mcp/run-worker.mjs`, `mcp/recording-player.html`, `bin/recover.mjs`, `firefox/session-holder.mjs`, `extension/` and `extension-firefox/`.

**Installed layout** (`~/.browser-pact`): `token`, `run/broker.sock`, `versions/<v>/`, `current` symlink, `extension/` (the folder Chrome loads), `extension-firefox/` (the folder the Session holder installs from), `bin/browser-pact-broker` launcher, `update.json`, `settings.json`, `logs/`, `reports/`, `recordings/`, `captures/`.

## Key flows and protocols

### Wire protocols (protocol version 2)

| Link | Transport | Framing | Messages |
| --- | --- | --- | --- |
| MCP client ↔ MCP server | stdio | MCP JSON-RPC (official SDK) | Tools only |
| MCP server ↔ broker | Unix socket `run/broker.sock` | Newline-delimited JSON | `hello` (protocol, token, agentKey, agentName, reconnectSecret) → `welcome`; `req` {id, op, args} → `res` {id, ok, result \| error}; `evt` |
| Broker ↔ extension | Chrome native messaging (stdin/stdout) | 32-bit length-prefixed JSON | `req` with agentKey stamped, `agent` connect/disconnect with proof, `ping`/`pong`, `ready`, `features`, `quiet`/`quietDone`, `update`, `idle?`/`idle`, `prepare`/`prepared`, `unreserve`, `reload`/`reloadDeclined`; in Firefox also `firefox.done`/`firefox.step` (navigation, reads, input and tool scripts) and `firefox.lost` |
| Service worker ↔ content script | `chrome.tabs.sendMessage` | Acknowledged messages | Control state, cursor moves, permits, input-seen queries |

The 30 broker operations are `hello`, `capabilities`, `spaces.list/create/close/switch/rename`, `space.claim/release/handoff/resume/setStatus/markError`, `space.giveBackNote`, `space.authorizeGiveBackNotes`, `space.readGiveBackNote`, `tabs.list/create/close/activate/navigate/adopt`, `downloads.list`, `cdp`, `input.batch`, `screenshot`, `record.state`, `panel.report`, `panel.report-copy`, and `run.cancel`.

Agent events are `cdp`, `control`, `space-closed`, `tab-closed`, `tab-removed`, `debugger-detached`, `debugger-attached` (engine rebuilds domain state), `extension`, `give-back-note-sent`, `panel`, `panel-report-copy` and, in Firefox only, `navigation` (what the top document of a managed tab does, which Chrome's debugger events say there).

### Flow 1: an agent click

1. The MCP tool `browser_click` enters `act()`: start a text watch if `waitForText`, mark open modals.
2. The engine takes the Space mutex, resolves the target (ref, selector, text, xpath, coordinates) across frames, scrolls it into view and checks it is the top hit.
3. The engine sends one `input.batch` with mouse steps and a `label`.
4. The service worker queues it on the Space’s FIFO executor. At the head, `gate()` checks owner and control state.
5. For each step: hit-test in the destination document, get a short-lived permit (1.5 s) acknowledged by that frame, open Chrome’s native gate (`Input.setIgnoreInputEvents(false)`), dispatch, close the gate, revoke the permit and ask what the page saw. For a wheel the permit goes first, and the gate closes once the pages it can scroll have drawn.
6. The worker restores the shield and relays cursor coordinates to the overlay.
7. Back in `act()`: ask the page’s watcher what changed. Only if something suggests that the page still reacts, wait for it: requests (up to 1 s), a new document, or up to 100 ms for a modal. Then settle and snapshot if asked. A modal, tab or request that comes after the receipt is reported with the next tool result.

### Flow 2: the person takes over

Dock button (trusted click only), hotkey or overview → service worker sets `USER_CONTROL(takeover)` → rejects queued commands, runs `Fetch.disable` on the tab and its iframe sessions, lifts emulation (after any capture in flight, ≤ 5 s), lowers the shield → broadcasts `control` → the engine fails waits with `USER_IN_CONTROL` and `browser_run` kills its child. Give back reverses it, and the engine re-applies its saved emulation.

### Flow 3: connect and authorize

The MCP server reads the token, generates a public `agentKey` and a private 256-bit reconnect secret, sends `hello`. The broker compares the token in constant time, hashes the secret into a verifier and tells the extension `agent connected` with the proof. The extension uses the proof to allow an explicit reclaim of Spaces restored from a checkpoint.

### Flow 4: auto-update

Check daily → download two assets in memory → verify Sigstore bundle, certificate identity (our workflow on the tag, repository and owner ids) and manifest hashes → unpack to `versions/X.Y.Z` → wait until no agent holds a Space → extension `prepare` (saves checkpoint, reserves Spaces) → write switch record, start watchdog → replace `extension/`, move `current` → extension reloads and starts the new broker → the new broker confirms when the same-version extension connects, or the watchdog rolls back after 60 s. Two failures mark a version bad.

### Flow 5: `browser_run`

The MCP server spawns `run-worker` with `node --permission` and an empty environment. Each script API call is one JSON line on stdout, executed in order through the same Engine methods. Results go back on stdin. Requests carry the `runId` so the extension refuses leftovers after the run ends.

## State, data model and errors

The service worker holds the authoritative state. The engine holds only per-process caches that it rebuilds after any reconnect. Nothing about page content is persisted except exported reports, recordings and captures.

| State | Owner | Lifetime | Contents |
| --- | --- | --- | --- |
| `SpaceSummary` | Service worker | Worker run, checkpointed | spaceId, name, windowId, groupId, createdBy, owner, ownerName, ownerConnected, control, userReason, statusText, actionRequired, error, tabs, isolation, createdAt |
| `SpaceTab` | Service worker | Same | tabId, openedBy, managed, url, title, active |
| Checkpoint | `chrome.storage.local` | 7 days when dormant | Versioned; ids, names, provenance, window and tab ids, masked http(s) URLs, active flag, reclaim verifiers. No titles, cookies or page data |
| Run epoch | `chrome.storage.session` | One browser run | Random value that binds saved Chrome ids to this run |
| Dock preferences | `chrome.storage.local` via a background handler | Permanent | Position, tucked edge |
| Executor queue | Service worker, per Space | Until run or rejected | Commands with 45 s deadline, bypass list for Fetch, Debugger, dialog and terminate commands |
| Refs, frames, network, console, events | Chrome driver, per tab | Until navigation (refs) or reconnect | `@ref` → backendNodeId map, request log with bodies, console ring, CDP event ring with sequence numbers |
| Emulation and intercept rules | Engine, per tab | Until reset or reconnect | Re-applied when control returns or a new debugger session starts |
| Reports, recordings | MCP process | Until export or process exit | In memory; frozen on connection loss |
| Token, update state, settings | Broker on disk | Permanent | `token` (0600), `update.json` (fsync), `settings.json` |

### Control state machine

| From \\ event | agent claim | agent handoff | agent resume | human Take over | human Give back | human Pause/Resume | human Stop | owner disconnects |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| AGENT\_CONTROL | – | USER(handoff) | – | USER(takeover) | – | → PAUSED | STOPPED, owner cleared | USER(agent-disconnected) |
| AGENT\_PAUSED | – | USER(handoff) | refused | USER(takeover) | – | → AGENT | STOPPED | USER(agent-disconnected) |
| USER(takeover) | refused | – | refused | – | → AGENT | – | STOPPED | flag only |
| USER(handoff) | → AGENT | – | → AGENT (owner) | – | → AGENT | – | STOPPED | flag only |
| USER(unclaimed, released, disconnected) | → AGENT | – | – | – | if owner connected | – | STOPPED | – |
| STOPPED | → AGENT (explicit) | – | – | – | – | – | – | – |

Implement it as a pure function in `shared/control.ts` with a table-driven unit test covering every rule of the transition table in the Technical specification (the table above is a summary; it leaves out `HUMAN_ASSIGN` and `AGENT_RECONNECTED`).

### Errors

Every failure crosses the wire as `{code, message, data?}` and reaches the agent as `CODE: message` with `isError: true`. Messages are written for an agent to act on: they say whether a retry is safe.

| Group | Codes |
| --- | --- |
| Request and auth | `BAD_REQUEST`, `UNAUTHORIZED`, `EXTENSION_NOT_CONNECTED`, `INTERNAL` |
| Spaces and tabs | `SPACE_NOT_FOUND`, `SPACE_NAME_IN_USE`, `SPACE_CLOSED`, `TAB_NOT_FOUND`, `TAB_NOT_IN_SPACE`, `TAB_NOT_MANAGED`, `TAB_PROTECTED`, `TAB_CLOSED` |
| Control (hard stops) | `NOT_OWNER`, `USER_IN_CONTROL`, `AGENT_PAUSED_TIMEOUT`, `STOPPED` |
| Debugger and pages | `DEBUGGER_ATTACH_FAILED`, `DEBUGGER_DETACHED`, `PROTECTED_PAGE`, `LOCAL_FILE`, `CERT_ERROR`, `PAGE_NAVIGATED` |
| CDP | `CDP_ERROR`, `CDP_METHOD_DENIED`, `UNSUPPORTED` |
| Input and elements | `TIMEOUT`, `INPUT_INTERRUPTED` (data.dispatched), `INPUT_BLOCKED`, `ELEMENT_NOT_FOUND`, `ELEMENT_AMBIGUOUS`, `ELEMENT_NOT_ACTIONABLE` |
| Tools | `FFMPEG_MISSING` |

### Failure handling

| Event | Required behaviour |
| --- | --- |
| Tab closed during a command | `TAB_CLOSED` or `DEBUGGER_DETACHED` in under 3 s |
| Navigation | Debugger stays; refs go stale (`ELEMENT_NOT_FOUND: stale`); shield re-applied at `document_start` |
| Agent process exits | Space → `USER(agent-disconnected)`, shield off, queue rejected |
| Extension reloaded or removed | Content scripts detect a dead runtime and remove the shield within 2 s. In Firefox the overlay stops showing and blocking when Firefox takes away the extension's style sheet |
| Firefox: Session holder lost | `browserLost`: Spaces go to the Person, no Agent gets back, every Space asks for a Firefox restart. No new Firefox starts while the old one has the profile open |
| Firefox: overlay cannot be put on the pages | The extension does not connect to the Broker, and tries again |
| Firefox: Person's command shortcuts on a Space page | Run by the overlay, which cancels the keys (`shortcuts` / `shortcut` messages) |
| Service worker restart | Reconcile live windows, detach old debuggers, Spaces restored released |
| Chrome restart | Spaces dormant under Saved Spaces; reopen on original reconnect or the person’s Restore |
| Protected page (`chrome://`) | `PROTECTED_PAGE`, never a fake success |

## Testing strategy and tooling

Create tests first, then build until they pass. A test is never loosened to get green.

| Layer | What | How we use it |
| --- | --- | --- |
| Typecheck | `tsc -p tsconfig.json` (TypeScript 7) | Required on every PR |
| Unit | 94 files, `node --test tests/unit/*.test.ts`, under a minute | Written first from the spec; every PR |
| End to end | 53 files, real Chrome with a temporary profile, the extension loaded, the real broker and MCP server; human input simulated as trusted events | Written first from the spec; run per area locally, full suite in CI |
| Manual | 7 `*.manual.ts` scripts (demo video, visual, Claude Code session, site), and one for a GNOME Wayland session | Run before releases on macOS; the GNOME one on Linux |
| Benchmark | `bench/agent.ts`, `bench/run.ts` against the quiz site | Check the bench |


**One harness.** `tests/e2e/harness.ts` starts the real broker and MCP server with a temporary state folder; every e2e file goes through it.

**Generate, don’t retype.** Tool schemas come from one source that CI checks against the Technical specification; the CDP known-methods list is generated from Chrome’s protocol files by `scripts/cdp-protocol-diff.mjs`.

**CI matrix** (GitHub Actions, `.github/workflows/ci.yml`):

| Tier | Runs |
| --- | --- |
| Every pull request (18 jobs) | Typecheck and unit on macOS and Linux; e2e Linux x86\_64 headless, Xvfb + openbox and GNOME Wayland, each in 3 shards; e2e macOS in 4 shards; the checks of G1 to G5 in a job of their own |
| Full (nightly, manual, `full-ci` label; 31 jobs, nightly 34) | Adds arm64, bare Xvfb and Brave on Linux, each in 3 shards, and Brave on macOS in 4; nightly also the current stable Chrome in 3, which measures the files |
| Benchmark (manual, with `run=benchmark`) | Typecheck and generated-file checks on Linux, then only `npm run benchmark` on the benchmark machine; its evidence is kept as an artifact |
| Release (tag `vX.Y.Z`) | build → attest (Sigstore provenance) → verify + smoke in headless Chrome → publish |

A job should end within 13 minutes: its limit is 20, and a slow machine or a retry needs the rest. E2E files are sharded by measured duration, with a list of the long ones (`scripts/e2e-shard.mjs`), and a failing file is retried once and reported as flaky (`scripts/e2e-ci.mjs`).

**Fixed ports:** test site 8765, files test 8766, cross-origin iframes 8767 and 8768, demo shop 8790.

**Known pitfalls:** JavaScript truthiness of `{}`, zod counting code points rather than UTF-16 units, JS number printing (`10` not `10.0`), and `toFixed` rounding ties.
