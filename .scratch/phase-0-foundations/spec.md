# Phase 0 — Foundations

Status: ready-for-agent

Source: Roadmap, Phase 0 (exit gate G0). Builds on the PRD, the Architecture design and the Technical specification, which are frozen for 1.0.

## Problem Statement

browser-pact is built test-first by one engineer working with coding agents, one phase at a time, and every phase closes at a gate whose tests must pass on the whole CI matrix. Today the repository holds only documents. There is no package, no CI, no way to start Chrome with the extension loaded, no test site, no fixed product identity, and no single source for the 41 MCP tool schemas or the CDP known-methods list.

Without these, Phase 1 cannot start the way the plan requires. Its gate tests (G1) cannot be written before the features, because there is nothing to run them in. A failing e2e test cannot be told apart from a broken harness. Tool schemas would be typed by hand and drift from the Technical specification that agents are tuned to. Identity values (extension id, native host name, state folder, env prefix) would be invented ad hoc and later break update verification.

## Solution

Phase 0 lays the ground every later phase stands on, and ends at gate G0:

- A TypeScript/Node 24 repository with the stack, scripts and module layout from the Architecture design, typechecking and unit tests running on every pull request.
- One product identity, fixed once: the extension key pair and the id it pins, the native host name `dev.browser_pact.broker`, the state folder `~/.browser-pact` overridden by `BROWSER_PACT_HOME`, the `BROWSER_PACT_` env prefix and the MCP server name `browser-pact`.
- One e2e harness that every e2e file goes through. It starts a real Chrome with a temporary profile and the built extension, registers the broker as a native host inside that profile only, starts the MCP server and talks to it as an MCP client, and simulates the Person with trusted input. It reports its own failures as harness errors, distinct from test failures.
- The test site server on its fixed ports, with the pages the G1 tests use.
- One source for the 41 tool input schemas, and a check that compares it with the Technical specification and fails CI on any difference.
- A generator that builds the CDP known-methods list from Chrome's protocol files, Chrome 125 to the pinned version.
- The CI matrix: the 14-job pull-request tier and the full tier, with e2e sharding by measured duration and retry-once flaky reporting.
- G1's test files, written from the Technical specification. They run green on the harness and fail only because the Phase 1 features are missing.

## User Stories

### Maintainer (the one engineer)

1. As the maintainer, I want one command to typecheck the whole repository, so that every pull request is checked the same way locally and in CI.
2. As the maintainer, I want one command to run every unit test in under a minute, so that I run them on every change.
3. As the maintainer, I want one command to run the e2e suite one file at a time in real Chrome, so that I can run the whole suite or one area locally.
4. As the maintainer, I want to run a single e2e file by name, so that I can work on one feature without the full suite.
5. As the maintainer, I want the product identity values defined once and imported everywhere, so that no module invents its own host name, folder or env prefix.
6. As the maintainer, I want the extension key pair generated once in Phase 0 and the extension id it pins recorded in the repository, so that the native host manifest, the installer and the updater agree on one id forever.
7. As the maintainer, I want the private extension key kept out of the repository, so that only I can produce a build with that id outside of an unpacked load.
8. As the maintainer, I want the native host name to be `dev.browser_pact.broker`, so that it satisfies Chrome's rule that host names have no hyphens.
9. As the maintainer, I want the state folder to be `~/.browser-pact` and overridable by `BROWSER_PACT_HOME`, so that tests and isolated instances never touch my real state.
10. As the maintainer, I want every environment variable to use the `BROWSER_PACT_` prefix, with test settings under `E2E_`, so that configuration is easy to find and never collides.
11. As the maintainer, I want the extension build to produce a loadable MV3 extension carrying our public key, so that Chrome gives it the pinned id from the first build.
12. As the maintainer, I want `npm run test-site` to serve the test site on 127.0.0.1:8765 with the extra origins on 8766, 8767 and 8768, so that I can open the e2e pages by hand.
13. As the maintainer, I want every port and the Chrome start timeout overridable by `E2E_*` variables, so that I can run two suites side by side or work around a busy port.
14. As the maintainer, I want the 41 tool input schemas in one source module, so that the MCP server, the docs check and later the `browser_run` script API all read the same definitions.
15. As the maintainer, I want CI to fail when a tool name, parameter name, type, default, minimum, maximum or required flag differs from the Technical specification, so that the tools agents are tuned to never drift.
16. As the maintainer, I want CI to fail when the agent instructions shipped by the MCP server differ by one character from the Technical specification, so that they ship word for word.
17. As the maintainer, I want the schema check to print each difference with the tool and parameter it concerns, so that I can fix it without diffing by hand.
18. As the maintainer, I want to regenerate the CDP known-methods list with one command, so that moving the pinned Chrome version is a reviewed, mechanical change.
19. As the maintainer, I want the generated known-methods list to contain every command of every protocol revision from Chrome 125 to the pinned version, so that a method only a newer Chrome adds stays unreachable until reviewed.
20. As the maintainer, I want the generator to report which methods were added or removed between the current list and the regenerated one, so that a Chrome bump shows me exactly what to review.
21. As the maintainer, I want the generated list to be deterministic (sorted, stable formatting), so that regenerating without a version change produces no diff.
22. As the maintainer, I want the pinned Chrome version recorded in one place, used by both CI and the generator, so that tests and the known-methods list describe the same Chrome.
23. As the maintainer, I want G1's tests written before any Phase 1 code, so that Phase 1 starts with a red suite that defines done.
24. As the maintainer, I want a report that classifies each failing G1 test as "feature missing" or "harness error", so that I can prove G0 holds before Phase 1 starts.
25. As the maintainer, I want the e2e harness to refuse to use my own Chrome profile or my own native-messaging folders, so that running tests can never change my everyday browser.
26. As the maintainer, I want the harness to clean up Chrome, the broker, the MCP server, the test site and the temporary folders after every file, even when a test fails, so that one failure does not poison the next file.
27. As the maintainer, I want the harness to keep Chrome's and the broker's logs of a failed file, so that I can diagnose a CI failure without rerunning it.

### Coding agent implementing later phases

28. As a coding agent implementing a Phase 1 feature, I want a single harness entry point that gives me a connected MCP client, a Person-input helper and the test-site URLs, so that every e2e test I write starts the same way.
29. As a coding agent, I want the harness to start the real broker and MCP server from the repository, so that e2e tests exercise the real processes and not mocks.
30. As a coding agent, I want the harness to give me several independent MCP clients (Agents) against one Chrome, so that I can test isolation between Agents.
31. As a coding agent, I want a helper that simulates the Person's clicks, keys and drags as trusted input, so that tests of take over, the Dock and the Shield behave as with a real Person.
32. As a coding agent, I want a helper that calls a tool and returns either the parsed JSON result or the `CODE: message` error, so that assertions read like the Technical specification.
33. As a coding agent, I want placeholder broker and MCP server entry points that start cleanly and answer every tool with a clear "not implemented" error, so that I replace them piece by piece instead of creating them from nothing.
34. As a coding agent, I want the placeholder MCP server to already register all 41 tools from the schema source with the shipped agent instructions, so that tool listing and input validation work before any behaviour exists.
35. As a coding agent, I want unit tests to import the planned modules by their planned names, so that a missing module shows up as a missing feature and the file I must create is obvious.
36. As a coding agent, I want the test site pages a test needs to be added together with that test, so that each page has a reason to exist.
37. As a coding agent, I want the repo's coding standards (ES modules, no build step for Node code, type stripping, no UI framework) enforced by the typecheck and the module layout, so that I follow them without guessing.

### Reviewer

38. As the reviewer of agent-written code, I want each Phase 0 change tied to a G0 condition or a named G1 test file, so that review stays small and checkable.
39. As the reviewer, I want no G1 test to be skipped, deleted or loosened to make it run, so that the gate stays honest.
40. As the reviewer, I want a test that cannot run on a platform to be skipped there with a stated reason, so that a skip is always a visible decision.
41. As the reviewer, I want a regression test proving the schema check fails on a deliberate mismatch, so that a check that always passes cannot slip in.

### CI

42. As CI, I want every pull request to run typecheck and unit tests on macOS and Linux, so that both platforms stay green.
43. As CI, I want every pull request to run e2e on Linux x86_64 headless, Xvfb + openbox and GNOME Wayland (headless mutter), each in 3 shards, plus one macOS e2e job, so that the 14-job tier from the Architecture design runs from day one.
44. As CI, I want a full tier (nightly, manual dispatch, `full-ci` label) that adds Linux arm64, bare Xvfb, and Brave on Linux and macOS, so that slower platforms are covered without blocking every pull request.
45. As CI, I want e2e files split into shards by their measured duration, so that shards finish at about the same time.
46. As CI, I want a failing e2e file retried once and, if the retry passes, reported as flaky in a warning and the job summary, so that flakes are visible but do not block.
47. As CI, I want unit tests never retried, so that a flaky unit test is treated as a bug.
48. As CI, I want to install the pinned Chrome version (and Brave stable on the full tier) and Node 24.15+, so that every job runs on known browser and runtime versions.
49. As CI, I want a nightly run on current Chrome stable, so that a behaviour change in a newer Chrome shows up before it reaches users.
50. As CI, I want the schema check and a known-methods freshness check to run on every pull request, so that drift is caught before merge.
51. As CI, I want the harness to time out a Chrome start after 30 s with a harness error, so that a stuck runner fails fast and is not reported as a product failure.

## Implementation Decisions

### Repository and stack

- One npm package: `"type": "module"`, `"private": true`, `engines.node` `^24.15.0 || >=26`. Runtime dependencies are exactly those listed in the Technical specification; dev dependencies are TypeScript (7), esbuild, `@types/chrome`, `@types/node`. Nothing else is added in Phase 0. The sigstore packages may be declared now or in Phase 5; they are not used before Phase 5.
- Node code runs with Node's type stripping; only the extension (and later the release) is bundled with esbuild. TypeScript settings must allow only erasable syntax so that type stripping runs every Node file unchanged.
- Folder layout follows the Architecture design's module table (`shared/`, `mcp/`, `broker/`, `extension/`, `scripts/`, `test-site/`, `tests/unit/`, `tests/e2e/`, `tests/fixtures/`). Phase 0 creates only what it needs; it does not create empty files for later modules.
- Scripts in Phase 0: `build`, `typecheck`, `test`, `test:e2e`, `test-site`, `mcp`, plus the schema check, the known-methods generator, and the CI shard and retry helpers. The rest of the script table arrives with its phase.

### Product identity

- One shared identity module, with no runtime dependencies so the extension, broker and MCP server can all import it, holds: product name, native host name `dev.browser_pact.broker`, MCP server name `browser-pact`, state folder default and the `BROWSER_PACT_HOME` override, the env prefix, the extension's public key and its derived id.
- The extension key pair is generated once. The public key goes into the manifest's `key`; the derived extension id is recorded in the identity module; a unit test checks that the id derives from the public key. The private key is kept by the maintainer outside the repository (as a CI secret only if a later phase needs one).
- The GitHub repository id and owner id pinned by the updater are not fixed in Phase 0; they belong to Phase 5. The Roadmap's "identity values" for Phase 0 are the four named in its table row.

### Extension, broker and MCP server placeholders

- The build produces a loadable MV3 extension with the manifest from the Technical specification (permissions, `key`, `minimum_chrome_version` 125, background module service worker, overlay content script declaration) and an empty service worker and overlay. Visual assets are placeholders.
- The broker entry point exists and can be launched as a native host, but implements nothing; Phase 1 replaces it.
- The MCP server entry point starts over stdio with the official SDK, uses the server name `browser-pact`, sends the agent instructions from the Technical specification word for word, and registers all 41 tools from the schema source. Every tool call answers `isError: true` with `INTERNAL: Not implemented in this build.` This message is the "feature missing" marker the G0 classification looks for; it uses an existing error code, so the 32-code list is unchanged.

### Tool schema source and check

- One module defines, per tool: name, zod 4 input schema (types, defaults, minimums, maximums, required flags, enums) and description. The two shared option groups (snapshotOpts, actionOpts) are defined once and reused.
- The check reads the Technical specification's MCP tools section and agent instructions, builds the expected list, converts the schema source to JSON Schema with zod 4's built-in conversion, and compares tool by tool and parameter by parameter. It exits non-zero and prints every difference.
- Tool descriptions are not compared word for word (the spec asks only that they say the same things as the Behaviour column); names, parameters, limits and the agent instructions are.
- Length limits are measured the way the spec intends; the check must account for zod counting code points rather than UTF-16 units (a known pitfall in the Architecture design).

### CDP known-methods generator

- The generator downloads Chrome's browser and JS protocol JSON files for every Chrome version from 125 to the pinned one, takes the union of all commands as `Domain.method`, and writes the known-methods module, sorted and deterministic. It prints added and removed methods against the current module.
- Downloaded protocol files are cached under the scratch/fixture area, never committed as a requirement for the unit test. The unit test for the generator runs on small fixture protocol files and needs no network.
- The pinned Chrome version is stored once and read by CI's browser install, the generator and the `E2E_` defaults.
- A CI freshness check regenerates from the cache or network on the nightly run and fails if the committed module is stale. (On pull requests it only verifies that the module is well formed and sorted, to keep pull-request jobs offline-safe.)

### E2E harness

- One harness module; every e2e file goes through it. It provides: start and stop of the whole stack per file, one or more connected MCP clients (each a separate MCP server process, i.e. a separate Agent), a Person-input helper, the test-site URLs, and a tool-call helper returning parsed JSON or the `CODE: message` error.
- It launches the installed Chrome (or Brave) with a fresh temporary profile, never the Person's. It writes the broker's native host manifest into that temporary profile's own native-messaging folder and points it at a launcher with a temporary `BROWSER_PACT_HOME`, so nothing outside temporary folders is written.
- It loads the built extension unpacked. Branded Chrome no longer honours `--load-extension` in current versions, so the harness loads it through a test-only browser connection over a pipe (with the flag Chrome requires for unpacked loading by automation). It then checks the loaded id equals the pinned id.
- The same test-only browser connection simulates the Person: trusted mouse, keyboard and drag input into a page. It is the harness's own connection, never visible to the Agent or to the MCP server, and it never sends commands on the Agent's behalf.
- On Linux it runs headless, under Xvfb + openbox, or under headless mutter, chosen by the CI job; on macOS it runs a normal window.
- Harness failures (Chrome did not start within 30 s, a port was taken, the extension id did not match, a process crashed during setup) throw a dedicated harness error type, so reporters can tell them apart from assertions.
- Teardown always runs: it stops the MCP servers, the broker, Chrome and the test site, keeps logs of a failed file in the CI artifacts, and deletes the temporary folders.

### Test site

- A dependency-free local server on 127.0.0.1:8765 (and `localhost` on the same port for cross-site frames), with 8766, 8767 and 8768 for the files test and extra origins. Ports and the Chrome start timeout come from `E2E_*` variables.
- Phase 0 adds only the pages the G1 e2e tests use. Pages for Phase 2 and later are added with their tests.

### G1 tests

- Written in Phase 0 from the Technical specification, before any Phase 1 code: unit `control`, `executor`, `broker`, `broker-client`, `cdp-scope`, `policy-keys-snapshot`; e2e `isolation`, `cdp-scope`, `close-space`, `foreign-extension`, `local-files`.
- The `control` unit test is table-driven and covers every rule of the transition table in the Technical specification, including `HUMAN_ASSIGN` and `AGENT_RECONNECTED`.
- Unit tests import planned modules by planned names; e2e tests go through the harness.
- A G0 classification script runs the G1 files and labels each failure: "feature missing" (a planned module not found, the `Not implemented in this build.` marker, or an assertion against placeholder behaviour) or "harness error" (the harness error type, or any failure before the first tool call). G0 holds only when no failure is a harness error, on every platform in the pull-request tier.

### CI

- One workflow with the pull-request tier (14 jobs) and the full tier (nightly, manual, `full-ci` label) exactly as in the Architecture design. The release tier is Phase 5.
- A shard helper splits e2e files by measured duration recorded from earlier runs (falling back to an even split by file count when no timings exist). A run helper runs each e2e file on its own, retries a failing file once, and reports a retried pass as flaky in a warning and the job summary. Unit tests are never retried.
- The pull-request tier also runs the schema check, the known-methods format check and the G0 classification.

## Testing Decisions

- A good test checks external behaviour through the highest seam available: what a command prints and exits with, what an MCP client sees, what a page receives. It does not test private helpers or internal file formats unless those formats are the contract.
- Three seams, agreed with the maintainer:
  1. **The e2e harness.** A harness smoke e2e file proves G0's first condition: on each platform the harness starts Chrome with the extension (pinned id), the test site and the broker, connects two MCP clients, lists exactly 41 tools whose input schemas come from the schema source, receives the agent instructions word for word, gets the `INTERNAL: Not implemented in this build.` marker from a tool call, delivers a simulated Person click to a test-site page, and tears down without leftover processes or temporary folders. A second case proves a harness failure (an unreachable Chrome binary, a taken port) surfaces as the harness error type.
  2. **Generator and check outputs.** Unit tests run the schema check against fixture specifications: an exact match passes; each kind of mismatch (missing tool, extra tool, wrong default, wrong limit, wrong required flag, one changed character in the agent instructions) fails with a message naming tool and parameter. Unit tests run the known-methods generator on fixture protocol files: union across versions, sorting, determinism (no diff on rerun), and the added/removed report. The real schema check also runs against the real Technical specification in CI.
  3. **The G1 test files themselves**, judged by the G0 classification: red only for missing features, never for harness errors.
- Also unit-tested: the identity module (the extension id derives from the committed public key; the state folder honours `BROWSER_PACT_HOME`), the shard helper (balanced split by duration, fallback without timings), and the retry helper (retry once, flaky report, no retry for unit tests).
- Prior art: none in this repository yet; these become the prior art. Unit tests use `node --test` on TypeScript files run by type stripping, one file per module, as the Technical specification requires.

## Out of Scope

- Any Phase 1 behaviour: the wire protocol, control state machine, executor, broker authentication, broker client, Spaces, tabs, ownership, the gate, CDP policy and site scope, the local-file guard, the Shield and Dock. Phase 0 writes their tests only.
- Test-site pages used only by Phase 2 and later tests; the demo shop; the benchmark; manual scripts.
- Installer, doctor, isolated Chrome, release build, release CI tier, Sigstore, updater, focus guard (Phase 5).
- Pinning the GitHub repository and owner ids in the updater (Phase 5).
- The product site, README, INSTALL, SECURITY, CONTRIBUTING (Phase 6).
- Any feature beyond the 1.0 PRD.

## Further Notes

- G0, from the Roadmap: the harness and CI run on every platform in the matrix; G1's tests fail only because their features are missing, never from a harness error; the schema check works.
- After G1, the remaining phases are estimated from how long Phases 0 and 1 took, so record start and end dates of this phase.
- Risk carried from the Roadmap: Linux window and focus behaviour can make e2e jobs flaky. The retry-once flaky reporting is the mitigation; a flaky file still gets an issue.
- Risk: Chrome changes behaviour between 125 and current stable. Pinning one Chrome version in CI plus the nightly current-stable run is the mitigation; the harness's extension-loading path is the first place such a change is likely to show.
