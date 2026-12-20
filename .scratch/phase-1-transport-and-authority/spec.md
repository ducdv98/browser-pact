# Phase 1 — Transport and authority

Status: ready-for-agent

Source: Roadmap, Phase 1 (exit gate G1). Builds on the PRD, the Architecture design and the Technical specification, which are frozen for 1.0, and on Phase 0 (G0), which left the harness, the test site, the tool schema source and G1's tests in place.

## Phase dates

- Phase 0 started on 2026-12-20. The end date awaits hosted matrix verification.
- Phase 1 started and ended on 2026-12-20 with local Linux arm64 verification. The hosted matrix is pending.

## Problem Statement

An Agent cannot yet do anything in the Person's Chrome. The broker, the MCP server and the extension are stubs: every tool answers `INTERNAL: Not implemented in this build.`, the extension has no service worker logic, and the shared modules (protocol, control state machine, executor) do not exist. G1's tests were written first in Phase 0 and fail only because these features are missing.

Until Phase 1 lands, nothing later can start. Input, snapshots, the overview, scripts and the installer all sit on one rule: only the service worker decides whether a command may run, and only the right Agent, at the right control state, reaches a tab. If that rule is built late or loosely, every later feature inherits a hole: another local process drives the browser, one Agent touches another's Space, the Person cannot take a Space back, or a raw CDP call reads profile-wide cookies.

## Solution

Phase 1 builds the transport and the authority, and ends at gate G1:

- The wire protocol, control state machine and per-Space executor in `shared/`, pure and dependency-free.
- The Broker: native messaging host, token-authenticated unix socket, Agent key stamping, reconnect proofs, one Broker per machine user.
- The Broker client in the MCP server: lazy connect, hello, request ids, timeouts, events, reconnect.
- The service worker as the single authority: Spaces, tabs, ownership, the gate, debugger sessions, CDP policy and site scope, the local-file guard.
- The overlay Shield and a basic Dock, so the Person can always take over.
- The Phase 1 MCP tools, wired to the Broker: `spaces_*`, `space_*`, `browser_tabs`, `browser_navigate`, `browser_evaluate`, `browser_cdp`, `browser_capabilities`. The other tools of the 41 keep answering the not-implemented marker until their phase.

G1 holds when the unit files `control`, `executor`, `broker`, `broker-client`, `cdp-scope`, `policy-keys-snapshot` and the e2e files `isolation`, `cdp-scope`, `close-space`, `foreign-extension`, `local-files` pass on the whole CI matrix, with the Phase 0 G0 check still green.

## User Stories

1. As an Agent, I want to connect to the Broker with a token, an Agent key and a reconnect secret, so that the Broker knows who I am and refuses everyone else.
2. As an Agent, I want my connection to be created lazily on my first request and re-created on the next request after a drop, so that a Broker restart does not kill my session.
3. As an Agent, I want a clear `UNAUTHORIZED`, `BAD_REQUEST` or `EXTENSION_NOT_CONNECTED` with the exact wording of the Technical specification, so that I know whether to fix the install, restart, or retry.
4. As an Agent, I want a request that times out to fail with `TIMEOUT` and `data.noReply: true` when the Broker never answered, so that I know whether anything was done.
5. As an Agent, I want all my pending requests to fail with `EXTENSION_NOT_CONNECTED` when the socket closes, so that I never wait on an answer that cannot come.
6. As an Agent, I want an `extension` event when the extension link goes up or down, so that my engine can drop state it can no longer trust.
7. As an Agent, I want to receive CDP, control, Space-closed, tab-closed and debugger events only for Spaces I own, so that I never see another Agent's pages.
8. As an Agent, I want to create a Space with a name and optional URL and get back the Space id and first tab id, so that I have a window of my own to work in.
9. As an Agent, I want my Space window to open unfocused, so that it never takes the keyboard from the Person.
10. As an Agent, I want a clear `SPACE_NAME_IN_USE` or `BAD_REQUEST` for a taken, empty or local-URL Space name, so that I can pick another.
11. As an Agent, I want to list, rename, switch to and close my Spaces, so that I can manage my work.
12. As an Agent, I want closing a Space that holds a Person-opened tab to release it instead of closing, so that I never destroy the Person's tabs.
13. As an Agent, I want to claim a Space that is unowned, released or whose Owner disconnected, so that I can continue work, and never one the Person took over.
14. As an Agent, I want to release a Space, hand off to the Person with a reason, resume after my own hand-off, and wait for control without claiming, so that I can work with the Person.
15. As an Agent, I want to set a status line and mark an error on a Space, so that the Person sees what I am doing and when I failed.
16. As an Agent, I want to list, open, close, select and adopt tabs in my Space, so that I can work with several pages.
17. As an Agent, I want `TAB_PROTECTED` when I close a tab the Person opened, so that I cannot lose their work.
18. As an Agent, I want `TAB_NOT_IN_SPACE`, `TAB_NOT_MANAGED` and `TAB_NOT_FOUND` for tabs outside my Space, so that I never touch the Person's tabs.
19. As an Agent, I want to navigate, reload and wait for load or commit, so that I can reach and refresh pages.
20. As an Agent, I want to evaluate JavaScript in a tab I manage, so that I can read and change page state.
21. As an Agent, I want to send a raw CDP command that passes the policy, so that I can use Chrome features no tool covers.
22. As an Agent, I want `CDP_METHOD_DENIED` with a reason for a denied method, so that I can choose another approach.
23. As an Agent, I want site-scoped CDP methods to work on my tab's own site and be refused for any other site, so that my commands cannot read or change other sites' data.
24. As an Agent, I want a method unknown to this version refused with an update message, so that a newer Chrome's methods cannot be reached before review.
25. As an Agent, I want to probe which CDP domains work on a tab with `browser_capabilities`, so that I can plan around what is unavailable.
26. As an Agent, I want `LOCAL_FILE` and `BAD_REQUEST` for any route to a local page, so that I can never read the Person's disk.
27. As an Agent, I want commands to run one at a time per Space in arrival order, so that my actions do not interleave.
28. As an Agent, I want a command that hangs to fail with `TIMEOUT` after its deadline and the queue to move on, so that one bad call never wedges a Space.
29. As the Person, I want to take over a Space at any moment and have the Agent's queued commands rejected, so that the Agent stops at once.
30. As the Person, I want my page input blocked while the Agent drives and unblocked when I take over, so that neither of us clicks on the other.
31. As the Person, I want a Dock with Take over, Pause, Resume, Stop and Give back, so that I can steer every Space from the page.
32. As the Person, I want Dock buttons to act only on my real clicks, so that a page script can never press them.
33. As the Person, I want Take over reachable from the toolbar icon and the hotkey as well, so that a stuck page cannot lock me out.
34. As the Person, I want Cancel on Chrome's debugging bar to count as Take over, so that the browser's own control also works.
35. As the Person, I want Stop to end the Agent's task and clear its ownership, so that it cannot continue until I ask.
36. As the Person, I want closing the last Agent tab to end the Space with `SPACE_CLOSED` for the Agent, so that closing a window is a clear signal.
37. As the Person, I want the Shield to remove itself within 2 s when the extension dies, so that a crash never leaves a page unusable.
38. As the Person, I want other extensions' frames removed from a Space tab and the web iframe kept, so that no other extension can interfere with an Agent's page.
39. As the Person, I want the Dock to show the Agent's label and the control state correctly, so that I always know who drives.
40. As the Person, I want no Agent to read or change another Agent's Space, so that two Agents on my machine stay apart.
41. As a local attacker, I want to be refused, so that no process other than browser-pact can drive the browser: the socket is private, the token is checked in constant time, unauthenticated sockets are dropped after 5 s, and the token never appears in a log.
42. As the maintainer, I want one Broker per machine user, so that two browsers never fight over one socket and the loser says why.
43. As the maintainer, I want the control state machine as one pure function whose table-driven test covers every rule, so that authority cannot be changed by accident.
44. As the maintainer, I want the Broker to stamp every request with the connection's Agent key, so that a client can never claim to be another Agent.
45. As the maintainer, I want the CDP policy checked in the extension in the specified order, so that the Agent-side checks are never the only protection.
46. As the maintainer, I want the policy keys and the known-methods list guarded by a snapshot test, so that any change to what is allowed is reviewed.
47. As the maintainer, I want G1's unit and e2e files to pass on every platform in the CI matrix, so that Phase 2 starts on a verified base.
48. As the maintainer, I want the not-yet-built tools to keep failing with the not-implemented marker, so that the G0 check still tells missing features from harness errors.

## Implementation Decisions

- **Shared modules** (`shared/`, no runtime dependencies so the extension, Broker and MCP server all import them): the wire types, error codes and protocol version 2; the control state machine as `transition(snapshot, event)` plus `gate(snapshot, agent)` and the `shieldActive` and `agentHolds` predicates; the per-Space FIFO executor with gate-at-head, pause wait and timeout, `cancelQueued`, `exclusive`, a 45 s default deadline clamped to 1–300 s and the Fetch/Debugger/dialog bypass list.
- **Control rules** follow the Technical specification's transition table exactly, including `HUMAN_ASSIGN` and `AGENT_RECONNECTED`, which the Architecture summary omits. Error messages are verbatim.
- **Broker** (`broker/`): length-prefixed native messaging on stdio, newline-delimited JSON on a unix socket. Auth checks in the specified order; 5 s auth timeout; 1 MB per line and 4 MB buffered limits; constant-time token compare; token file 0600 created on first start and tightened if looser; folder 0700 and socket 0600; stale socket replaced; a second Broker keeps its native port open and serves nothing; clean shutdown removes the socket. Agent name sanitised; reconnect secret hashed into a proof; bad secrets replaced for that connection only. Only the 26 listed operations are forwarded; any other `op` is `BAD_REQUEST`. The Broker identifies the browser that started it from its parent process.
- **Broker client** (`mcp/`): lazy connect, hello, per-process Agent key, request ids, 60 s default timeout with per-call override, event dispatch, reconnect on next request, pending requests failed on close, `runId` pass-through.
- **MCP server**: registers the 41 tools from the Phase 0 schema source. The Phase 1 tools call the Broker and map results and errors to `CODE: message` with `isError: true`; local URLs are refused here and again in the extension; the other tools keep the not-implemented marker. The MCP-side engine is out of scope; `browser_evaluate` and `browser_navigate` use only the CDP and tab operations Phase 1 provides.
- **Service worker** (`extension/`): the single authority. It owns Spaces, tabs, ownership, the gate, debugger sessions and the CDP policy. Modules: Space and tab registry with ownership and provenance (`openedBy`, `managed`), per-Space executor wiring, debugger session manager, CDP policy and known methods, local-file guard, native connection with 1 s to 30 s backoff and agent connect/disconnect with proofs, and a minimal checkpoint.
- **CDP policy** is a pure module: shape checks, deny-list with reasons, local-URL refusal, trace config allow-list, site scope per method, known-methods check, `Input.*` routed to the input gate. Order is as in the Technical specification. Its public surface is `checkCdpPolicy` and a set of policy keys snapshotted by test.
- **Local-file guard**: `Fetch.enable` pattern for `file:` on every debugger session, merged with the Agent's own patterns and restored on `Fetch.disable`; `webNavigation`, tab URL and CDP navigation events mark a tab; a marked tab refuses commands with `LOCAL_FILE` until a non-local document loads.
- **Overlay and Dock**: the content script draws the Shield (hit-test blocker plus capture-phase listeners from `document_start`, Dock exempt, 2 s fail-open heartbeat) and a basic Dock with the buttons and lines per control state, trusted clicks only, Agent label rules, and the drag-and-tuck persisted through a background handler. Edge light, cursor, dot field, overview and notifications are Phase 3.
- **Input gate**: the native gate and permits are Phase 2. Phase 1 only enforces the Shield and rejects `Input.*` raw CDP with a defined `UNSUPPORTED` result until Phase 2; the e2e tests for G1 do not use input.
- **Extension manifest** carries the pinned key, permissions, content scripts, commands and `toggle-control` with `Alt+Shift+E`; the toolbar icon opens a placeholder page until Phase 3.
- **Identity** values come only from the Phase 0 identity module. No module invents a name, folder or env var.
- **Chrome facts to respect**: native messaging 1 MB host→extension limit; zod string limits count code points; MV3 service worker can restart at any time, so authority state is rebuilt from the checkpoint and live windows, never assumed.

## Testing Decisions

- A good test checks external behaviour through the highest seam: what an MCP client sees from a tool call, what a socket peer receives, what a page does. It does not test private helpers. Tests are not loosened to get green; the Technical specification wins on any disagreement.
- Seams (all pre-existing from Phase 0; no new seams):
  1. **E2E through the harness**: a real Chrome with the built extension, the real Broker and MCP server, driven as an MCP client, with the Person simulated by trusted events. Files: `isolation`, `cdp-scope`, `close-space`, `foreign-extension`, `local-files`.
  2. **Unit at three module interfaces**: the pure state machine and executor (`control`, `executor`), the Broker against a fake extension over stdio plus the Broker client against a fake Broker (`broker`, `broker-client`), and the CDP policy function plus its snapshot (`cdp-scope`, `policy-keys-snapshot`).
- Prior art: the G1 test files and `tests/unit/broker-wire.ts`, `tests/e2e/g1-tools.ts` and `tests/e2e/person.ts` written in Phase 0; `node --test` on TypeScript by type stripping.
- `npm run check:g1` requires all G1 files and the harness smoke test to pass on the CI matrix. `npm run check:g0` accepts passing files and classified feature-missing failures. Both commands reject harness errors and use the smoke test to verify the exact not-implemented marker for `browser_snapshot`.
- Where a Phase 1 behaviour in the Technical specification has no G1 test yet (Dock states, Stop, take over from the toolbar icon), add a unit or e2e file rather than leaving it unchecked.

## Out of Scope

- Engine: element resolution, snapshots, settle, waits, input bursts, permits, screenshots, network, console (Phase 2).
- Overlay visuals beyond the Shield and basic Dock, the overview, previews, Saved Spaces UI, notifications, hotkeys beyond take over, full checkpoint restore and reclaim UI (Phase 3). Phase 1 keeps only the minimal checkpoint the extension needs.
- `browser_run`, reports, recordings, the side panel (Phase 4).
- Installer, doctor, release build, updater, focus guard (Phase 5). The Broker's `prepare`, `idle?`, `reload` and `quiet` messages are not built.
- Brave and arm64 coverage of the full CI tier, the benchmark, manual scripts and documents (Phase 6).
- Any feature beyond the 1.0 PRD.

## Further Notes

- Seams were taken from the existing G1 tests and need no new decision. If the maintainer wants a different seam, say so before tickets are cut.
- Record the start and end dates of this phase: after G1 the remaining phases are estimated from how long Phases 0 and 1 took.
- Risk from the Roadmap: Linux window and focus behaviour can make e2e flaky; the retry-once flaky report is the mitigation.
- Risk: MV3 service worker restarts during a test. Keep authority state derivable from the checkpoint and live windows.
- Suggested ticket order: shared protocol, control and executor; Broker and Broker client; service worker Spaces and tabs with ownership; CDP policy and site scope; local-file guard; Shield and basic Dock; MCP tool wiring; G1 gate.
