# Phase 5 — Install, release, updates

Status: ready-for-agent

Source: Roadmap, Phase 5 (exit gate G5). Builds on the PRD (FR-10), the Architecture design and the Technical specification (frozen for 1.0; section "Install, diagnostics, isolated profile, auto-update and releases"), and on Phase 1 (the Broker, its native messaging link and the `ready` message). Phase 5 needs only the Broker, so it does not depend on Phase 3 or 4 work.

## Phase dates

- Started 2026-12-21; tickets 01 to 13 implemented and green locally the same day; ticket 14 (real rehearsal) done 2026-12-21 (see G5 status below).
- The hosted CI matrix has confirmed G2, G3 and G4 since (see their specs). Phase 5 adds the first workflow that cannot be tested locally end to end (release attestation), so a real run on the origin repository is part of G5.

## G5 status

- Local evidence (2026-12-21, arm64 Chromium 161): every unit file passes (`npm test`), and every e2e file including `release-smoke` passes, G1 to G4 included. `release-smoke` installs the built release through the installer into a throwaway profile, loads its real extension in headless Chromium and sees the bundled Broker report `ready` with layout `release`.
- The production Sigstore verifier was checked against a real signed provenance bundle (kept as a test fixture). Attestations are signed by GitHub's own Sigstore instance, so two roots are pinned: the public-good root and GitHub's. The public-good path (transparency-log and SCT thresholds) has no real bundle to test against yet.
- **The files of G5 hold on the whole hosted CI matrix** (runs 51857330512, 51862107612 and 51870816380 on c5c37ab, 2026-12-26, no retry of a test: Linux x64 (headless, xvfb, openbox, Wayland), Linux arm64, macOS, and Brave on Linux and macOS).
- **Open on 2026-12-21, needs a human:** the release workflow has never run on the origin repository; the real 0.0.1 to 0.0.2 update, the forced rollback and the 6-hour wait (ticket 14) are not done; GNOME Wayland focus guard on a real session and Brave on macOS are untested. Tag pushes publish releases from the origin repository, so they were not done without the owner's go-ahead.
- Work was done by Claude directly because the delegated Codex runs hit their quota after ticket 01.

## Problem Statement

Today browser-pact only runs from a checkout, wired by test harness code. A Person who wants it must register the Broker with their browser by hand, create the token, write the MCP config and know which folder Chrome should load. There is no way to check that an install works, no way to try the product in a browser profile separate from their own, and no release: a fix cannot reach installed copies. On GNOME Wayland every new Space window steals focus, so the Person is interrupted each time an Agent opens one. A coding Agent asked to "set up browser-pact" has no instructions to follow.

## Solution

Phase 5 makes browser-pact installable, diagnosable, releasable and self-updating, and ends at gate G5:

- Installer: one command writes the installed layout under the state folder, registers the Broker for the chosen browser, and writes the MCP config. It never replaces anything it did not create, and has `--dev` and `--uninstall` modes.
- Doctor: one command checks the whole install and says what to do about each failure.
- Isolated Chrome: a separate browser process with its own profile and its own Broker, for trying or testing without touching the Person's browser.
- Release build: a reproducible tarball with a manifest of file hashes, built by a four-job workflow that signs it with keyless Sigstore provenance, verifies it exactly as the updater will, smoke-tests it in headless Chrome and only then publishes.
- Updater: inside the Broker, checks the releases of our repository, verifies provenance against a pinned trust root, unpacks, waits until no Agent holds a Space, switches versions with a watchdog that rolls back a release that does not start.
- GNOME focus guard: lets a Space window open in the background on GNOME Wayland without the Person's focus-new-windows setting being lost.
- Brave support in the installer and doctor, and `INSTALL.md` written for a coding Agent.

G5 holds when the unit files `install*`, `updater`, `update-*`, `tar`, `prepare`, `release-workflow` and `focus-guard`, and the e2e file `release-smoke`, pass on the whole CI matrix, with G1 to G4 still green, and a real update 0.0.1 → 0.0.2 and a forced rollback have been done on throwaway releases of our repository.

## User Stories

### Install

1. As a Person, I want one command to install browser-pact for my browser, so that I do not register anything by hand.
2. As a Person, I want the installer to need no `sudo`, so that I never give it more authority than my own user has.
3. As a Person, I want the installer to write only inside the state folder and the browser's native host folder (plus the MCP config), so that I know exactly what it touched.
4. As a Person, I want the state folder to be owner-only with owner-only files, so that other local users cannot read my token.
5. As a Person, I want a fresh 32-byte random token created on first install and kept on later installs, so that MCP configs stay valid across updates.
6. As a Person, I want to choose Chrome, Brave, Edge or Chromium with `--browser`, so that browser-pact works with the browser I use.
7. As a Person, I want `--host-dir` for any other Chromium browser, so that a browser outside the list can still be registered.
8. As a Person, I want `--host-dir` to override `--browser`, and be refused together with `--user-data-dir`, so that the target of registration is never ambiguous.
9. As a Person, I want `--home` to choose the state folder, so that I can keep an install apart from my default one.
10. As a Person, I want the native host manifest to allow only our extension's fixed origin, so that no other extension can start the Broker.
11. As a Person, I want a launcher that sets the state folder when it is not the default, repairs an interrupted switch, then starts the Broker with errors logged, so that a half-finished update never leaves me with a dead Broker.
12. As a Person, I want the installed extension folder to be a stable path that Chrome loads unpacked, so that updates do not make me load it again.
13. As a Person, I want a clear explanation of the one manual step (Developer mode, Load unpacked, which folder), so that I can finish setup in a minute.
14. As a Person, I want the installer to print the exact `claude mcp add` command for use from any folder, so that I can use browser-pact outside one checkout.
15. As a Person, I want the installer to write `.mcp.json` in the checkout so that it runs the installed MCP server, so that a project works with no more setup.
16. As a Person, I want the installer to warn when several browsers are registered, so that I know only the first started owns the socket.
17. As a Person, I want the installer to refuse a state folder where the managed marker is missing, `current` is not a symlink or the extension folder has no `release.json`, so that it never overwrites something I made.
18. As a Person, I want those refusals to happen before anything is written, so that a refusal leaves no half-install.
19. As a Person, I want the installer to take the update lock, so that it cannot race an update in progress.
20. As a Person, I want re-running the installer to be safe and to switch `current` atomically, so that I can repair or upgrade by hand.
21. As a maintainer, I want `--dev` to bundle the Broker into the state folder and use the built extension and the MCP server from the checkout with no auto-update, so that I can work on browser-pact with a real install.
22. As a Person, I want `--uninstall` to remove what the installer made and the native host registration, and leave my browser profile alone, so that removal is clean.
23. As a Person, I want a Snap-packaged Chromium to be flagged as likely blocking native messaging, so that I do not debug a hopeless setup.
24. As a Person on Brave, I want the installer to register the folder Brave reads on my platform, so that Brave works as Chrome does.

### Doctor

25. As a Person, I want one `doctor` command that prints ok or fail for each check, so that I see the health of my install at a glance.
26. As a Person, I want every failed check to say what to do next, so that I can fix it without reading the specification.
27. As a Person, I want doctor to check platform and display (macOS, Linux with Wayland, X11 or none), so that I learn early if a Space cannot open.
28. As a Person, I want doctor to check Node 24 or later, so that a wrong Node is the first thing I hear about.
29. As a Person, I want doctor to check each registered browser's executable and version (125 or later), with `CHROME_PATH`, `BRAVE_PATH` and similar overrides, so that an old browser is caught.
30. As a Person, I want doctor to check dependencies, the token's presence and owner-only mode, and that a launcher exists for each registered browser, so that a broken registration is named.
31. As a Person, I want doctor to check that an installed release or a built extension exists, so that I know whether I can load it.
32. As a Person, I want doctor to ask the Broker whether the extension is connected and show its version, so that I know the last step worked.
33. As a Person, I want doctor to say which browser serves Agents, so that I know why a second browser does nothing.
34. As a Person, I want doctor to show the updater state and why updates are off, if they are, so that I can trust or change it.
35. As a Person, I want doctor to accept `--browser`, `--host-dir` and `--home`, so that it checks the same target the installer used.
36. As a coding Agent, I want doctor's exit status to say pass or fail, so that I can wait for it in a script.

### INSTALL.md for agents

37. As a coding Agent, I want an `INSTALL.md` with exact requirement checks per OS, so that I set up browser-pact without guessing.
38. As a coding Agent, I want to be told never to install other software or use `sudo` without asking, so that I stay within what the Person allowed.
39. As a coding Agent, I want to be told never to touch the browser profile, so that I cannot damage the Person's browser.
40. As a coding Agent, I want to be told to wait until doctor reports the extension connected before finishing, so that I do not call setup done too early.
41. As a coding Agent, I want to be told to ask the Person to restart the agent client at the end, so that the new MCP server is loaded.

### Isolated Chrome

42. As a developer, I want a separate browser process with its own profile and its own state folder, so that I can try browser-pact without touching my real browser.
43. As a developer, I want the extension installed in that process and its Broker registered for it, so that it works without a manual load.
44. As a developer, I want the browser controlled through a pipe held only by the launcher, with no TCP port, so that no local port exposes the browser.
45. As a developer, I want the browser to exit when its launcher does, so that no orphan keeps the profile locked.
46. As a developer, I want the printed `claude mcp add` command for that instance, with its state folder set, so that I can point an Agent at it.
47. As a developer, I want `--browser`, `--headless` and `--url` options, so that I can pick the browser, run without a display and open a page.
48. As a developer, I want a profile to stay with the browser that created it, so that a profile is never opened by an incompatible browser.
49. As a developer on Linux with Brave, I want the launcher to keep Brave's per-user folders inside the profile, so that native host lookup works with `--user-data-dir`.
50. As a developer on macOS with Brave, I want isolated mode refused with an explanation, so that cookies and passwords are not moved out of the Keychain.

### Release build and workflow

51. As a maintainer, I want a release made by pushing tag `vX.Y.Z`, so that releasing is one deliberate action.
52. As a maintainer, I want the tag to equal the version in `package.json`, the extension manifest and the shared version constant, with a test keeping them equal, so that no release ships mismatched versions.
53. As a maintainer, I want the build job to fail closed if the tagged commit is not an ancestor of the main branch, so that a release cannot come from an unreviewed branch.
54. As a maintainer, I want the build job to install dependencies without running install scripts, then typecheck and run the unit tests, so that a broken build is never signed.
55. As a maintainer, I want a reproducible tarball (fixed order and mtime, relative paths, no top folder, only files and directories), so that the same commit always gives the same hash.
56. As a maintainer, I want a `manifest.json` with name, version, protocol min and max, and the SHA-256 of every other file, so that an update can check every file.
57. As a maintainer, I want the release to hold the Broker, MCP server, script runner, recording player, recovery script and extension, so that an installed copy needs nothing from the checkout.
58. As a maintainer, I want the attest job to have only the permissions signing needs, no checkout and no npm, so that no npm code runs where something can be signed.
59. As a maintainer, I want the signing action pinned by commit SHA, so that a moved tag cannot change what signs releases.
60. As a maintainer, I want the verify job to check the tarball and bundle exactly as the updater will, so that a release the updater would refuse is never published.
61. As a maintainer, I want the smoke step to unpack the release, register its Broker for a throwaway profile, load its extension in headless Chrome and wait for `ready`, so that a release that cannot start is never published.
62. As a maintainer, I want the publish job to be the only one with write access to contents, creating the release with exactly the tarball and bundle, so that nothing else can alter a release.
63. As a maintainer, I want tests on the workflow file itself (four jobs, permissions per job, pinned actions, job order), so that a refactor cannot weaken it unnoticed.

### Updater

64. As a Person, I want updates checked only by the Broker that owns the socket, so that two browsers never both update.
65. As a Person, I want updates only from an installed release whose extension reports the release layout, so that a development checkout is never overwritten.
66. As a Person, I want updates off, with a reason shown, on a Node that Sigstore verification does not support, so that an unverifiable update is never applied.
67. As a Person, I want `{"autoUpdate": false}` in the settings to turn updates off, so that I control my install.
68. As a Person, I want the first check 30 seconds after start and then daily, so that updates are timely without polling.
69. As a Person, I want only a newer `vX.Y.Z` release that is not a draft, prerelease or marked bad, has both assets and is at least 6 hours old to be offered, so that a bad release can be pulled before it reaches anyone.
70. As a Person, I want a release older than the highest I have seen to be ignored, so that a downgrade cannot be forced.
71. As a Person, I want the check to send only a fixed User-Agent and Accept header, so that nothing about me or my machine leaves it.
72. As a Person, I want every request and redirect restricted to https on four named GitHub hosts, with no port or credentials and at most 5 redirects, so that a redirect cannot take the download elsewhere.
73. As a Person, I want size limits (512 KB API, 256 KB bundle, 8 MB tarball, 32 MB unpacked) and timeouts per request, so that a hostile server cannot exhaust memory or hang the Broker.
74. As a Person, I want both assets downloaded into memory and verified before anything touches the disk, so that an unverified file never exists on it.
75. As a Person, I want verification against a pinned trust root of signature, certificate chain, embedded SCT, transparency-log inclusion and timestamp, so that a forged bundle is refused.
76. As a Person, I want the certificate identity compared literally (our workflow on the tag ref, the GitHub Actions issuer, our repository URL, tag ref, numeric repository id and owner id, a GitHub-hosted runner), so that a re-created or look-alike repository does not match.
77. As a Person, I want the provenance statement to name the tarball and its SHA-256, so that the signature covers this exact file.
78. As a Person, I want the archive to hold only plain files with safe relative paths and a manifest that matches every file and the tag version, so that a crafted tarball cannot write outside its folder.
79. As a Person, I want any verification failure to drop the update, log it, show it in the Overview and retry only the next day, so that I see it and a flaky server is not hammered.
80. As a Person, I want the unpack to happen under the update lock into a temporary folder renamed into `versions/X.Y.Z`, so that a crash never leaves a half-unpacked version that looks complete.
81. As a Person, I want the updater to wait until no Agent holds a Space and no command is in flight, rechecking every minute, so that an update never interrupts an Agent.
82. As a Person, I want the extension to agree to `prepare` only with no Space held and a freshly saved checkpoint, and then to hold Spaces from Agents for 30 seconds or until `unreserve`, so that nothing starts mid-switch.
83. As a Person, I want a refused `prepare` to back off 5 minutes, then 30 minutes, then until the next daily check, so that a busy browser is not pestered.
84. As a Person, I want the updater to drop an update if I installed by hand meanwhile, so that my manual install wins.
85. As a Person, I want the switch to write its record durably before changing anything and to start the rollback watchdog and wait for its ready line, so that a crash at any point is recoverable.
86. As a Person, I want the extension folder replaced by a fresh copy renamed into place and `current` moved atomically, so that there is never a half-replaced folder.
87. As a Person, I want the extension to re-check after the reload message and be able to decline, with the old version put back at once, so that a bad release cannot force itself in.
88. As a Person, I want the new Broker to confirm only when the extension of the same version connects, so that a Broker that starts but cannot work does not count as success.
89. As a Person, I want the watchdog (from the previous version) to wait 60 seconds from the switch or the new Broker's start, at most 180, and then switch back, so that a release that does not start undoes itself.
90. As a Person, I want a version that fails twice marked bad forever, so that I am not offered it again.
91. As a Person, I want the previous version kept after a confirmed update and older ones removed, so that rollback is possible but disk use stays small.
92. As a Person, I want a launcher-time recovery that undoes a switch whose watchdog died, so that a crash of the watchdog itself cannot strand me.
93. As an Agent, I want requests during a switch to fail with `EXTENSION_NOT_CONNECTED` and a message that an update is installing and to retry in seconds, so that I know to retry.
94. As an Agent, I want an MCP server started before an update to keep working through the previous protocol and to show a one-time notice, so that my session survives an update.
95. As a Person, I want the Overview to show updater state (checking, downloading, waiting for idle, switching, off with reason, failed), so that I know what the updater is doing.
96. As a Person, I want the Broker to accept the current protocol and, normally, the one before it, with a release able to raise the minimum in its manifest, so that updates stay compatible with running Agents.

### GNOME focus guard

97. As a Person on GNOME Wayland, I want a new Space window to open without taking my focus, so that an Agent opening a Space does not interrupt what I am typing.
98. As a Person, I want the guard to change `focus-new-windows` to `strict` for at most 3 seconds and then restore my value, so that my desktop setting is not changed for good.
99. As a Person, I want my original value written to disk before the change and repaired at the next Broker start, so that a crash cannot leave my setting changed.
100. As a Person, I want the restore to happen only if the value is still `strict`, so that a change I made meanwhile is respected.
101. As a Person, I want nothing to change if the value already is `strict`, so that the guard leaves a good setting alone.
102. As a Person, I want the guard to run one exact fixed command with nothing from any request in it, so that no Agent can run a command through it.
103. As a Person, I want only the extension (not an Agent) able to ask the guard, with a short lease that expires after 1.5 seconds of waiting, so that a lease cannot be held open.
104. As a Person, I want `{"gnomeFocusGuard": false}` to turn the guard off, so that I can opt out.
105. As a Person on X11, I want the Space window activated just before each agent press, so that the window manager does not report my real pointer mid-press.
106. As a Person on Wayland, I want the extension to stop asking for focus after two refusals, so that a compositor that refuses is not asked forever.
107. As a Broker, I want to release the guard within 800 ms on stdin end or a signal, so that shutting down restores the setting promptly.

### Brave and platforms

108. As a Person on Brave, I want install, doctor and isolated mode to treat Brave as a first-class browser on Linux and macOS, so that Brave works as Chrome does.
109. As a maintainer, I want the matrix to include Brave on Linux and macOS in the full tier, so that Brave regressions are caught.
110. As a Person on Chrome or Edge or Chromium, I want the Broker to know which browser started it, so that doctor and the Overview name the right one.

### Real release rehearsal

111. As a maintainer, I want throwaway releases 0.0.1 and 0.0.2 cut from our repository, so that update and rollback are tested against the real pipeline once.
112. As a maintainer, I want a forced rollback test (a release whose extension does not connect), so that the watchdog is proven on a real install.
113. As a maintainer, I want the 6-hour wait planned into the gate, so that the rehearsal is not blocked at the last moment.

## Implementation Decisions

- **Version identity.** A single shared version constant, kept equal to the package and extension manifest versions by a unit test. The tarball manifest and the updater compare against it.
- **Install module.** A pure planner that, given the platform, browser choice, options and the state of the target folders, returns the list of writes or a refusal, and a thin executor that applies it. The planner owns every refusal (managed marker, symlink rule, release marker, conflicting options) so refusals are decided before any write. The executor takes the update lock for the duration. All writes use owner-only modes. `current` is switched by creating a new relative symlink and renaming it over the old one.
- **Install layout.** As in the Technical specification: token, run folder, versions with a managed marker each, `current` symlink, stable `extension` folder holding `release.json`, `bin` with the launcher and recovery script, `update.json`, `settings.json`, logs, reports, recordings, captures. The native host manifest name, extension origin and state folder variable come from the existing identity values; no new identity values are introduced.
- **Native host folders.** One table keyed by platform and browser, shared by installer, doctor and uninstall. `--host-dir` bypasses the table.
- **Dev layout.** Same planner, different source: Broker bundled to the state folder, extension from the build output, MCP server from the checkout, updater disabled by the Broker seeing the `dev` layout in the extension's `ready` message (already accepted by the Broker).
- **Doctor module.** A list of independent checks, each returning ok or fail with a next step, so the output and exit status come from one list. Browser executable lookup honours the per-browser path variables. The extension-connected check asks the running Broker over its socket with the same token as an Agent; it does not read the browser profile.
- **Isolated Chrome.** A launcher script that owns the debugging pipe, installs the extension through the pipe, writes a separate state folder and native host registration inside the isolated profile, and ties the browser's lifetime to its own. It reuses the installer planner for the registration, targeting the isolated profile folder.
- **Release build.** One script producing the tarball and manifest from the bundled outputs; reproducibility is a property tested by building twice. A second script verifies a release using the same verification code the updater uses (single implementation, two callers). A third script performs the smoke run.
- **Workflow.** Four jobs with distinct permissions as specified. The workflow file is treated as a tested artifact: its shape (jobs, permissions, pinned actions, ancestor check, ignore-scripts install) is asserted by unit tests.
- **Updater module split.** Pure state machine (offer rules, backoff, bad-version rules, switch record) separated from effects (HTTP, filesystem, process). Effects are injected: a download function restricted by the host and redirect rules, a Sigstore verifier, a clock, a filesystem, and the link to the extension. This is what lets tests use a fake GitHub and a fake verifier.
- **Verification module.** Parses the bundle with the protobuf spec types, verifies against a pinned trust root file shipped with the Broker, then checks the certificate identity fields and the provenance statement. The pinned values (repository id, owner id, organisation) are constants in one place.
- **Tar reader.** A minimal reader that accepts only regular files and directories, rejects absolute paths, parent references, links and devices, enforces the unpacked size limit while reading, and returns entries for manifest checking. Inflate runs off the main thread.
- **Layout module.** Knows the installed folders and performs the unpack-then-rename and the extension replace-then-rename, so these two sequences exist once.
- **Prepare protocol.** The Broker↔extension messages `idle?`/`idle`, `prepare`/`prepared`, `unreserve`, `reload`/`reloadDeclined` and `update` are added to the shared protocol. The extension's `prepare` agrees only with no Space held and a freshly saved checkpoint, then refuses to hand any Space to an Agent for 30 seconds or until `unreserve`. `reload` is declinable.
- **Watchdog and recovery.** The watchdog is the previous version's Broker started detached in a watchdog mode, printing a ready line; the recovery script, run by the launcher before the Broker, undoes a switch record that is still unconfirmed and older than the watchdog's limit. Both read the same durable switch record.
- **Update state file.** Persisted with fsync: highest version seen, bad versions with failure counts, last check time, switch record. A corrupted file is treated as empty, never as permission to apply an update.
- **Agent-facing behaviour.** During a switch the Broker refuses Agent requests with `EXTENSION_NOT_CONNECTED` and the specified message. The MCP server shows a one-time update notice. The Overview shows updater state from the `update` message.
- **Focus guard module.** Owns the lease, the single fixed command, the 3-second cap, the restore rule and the on-disk record of the original value. The command runner is injected so tests never call the real tool. The extension's quiet request is the only trigger; the protocol does not let Agents send it. The Broker announces `focusGuard` in its `features` message according to settings and platform.
- **Settings.** `autoUpdate` and `gnomeFocusGuard` in `settings.json`, both default on. A missing or invalid file means defaults.
- **Documentation.** `INSTALL.md` for coding Agents, with rules as in the user stories. README, SECURITY and CONTRIBUTING are Phase 6.
- **CI.** The gate checker learns G5 files like G1 to G4, and `check:g5` requires the G5 files plus G1 to G4. The matrix adds the release-tag workflow and the full-tier Brave jobs.
- **No new network listeners.** The updater's GitHub requests are the only outbound traffic added, matching the privacy rule that nothing about the Person is sent.

## Testing Decisions

- A good test checks external behaviour only: files on disk and exit codes for the installer and doctor; messages and state files for the Broker; verdicts for verification; the bytes of a release. It does not assert on private functions or the order of internal calls.
- **Seam 1 — install and doctor as commands.** Run the real scripts with a temporary home and temporary native host folder. Cover every refusal (no write happens), idempotent re-run, `--dev`, `--uninstall`, option conflicts, each browser's host folder on each platform (platform passed in), the manifest contents, the launcher script, owner-only modes, and doctor's output and exit status for each failing check. Prior art: harness registration code and the check-g0 and check-tool-schemas script tests.
- **Seam 2 — the real Broker against a fake extension, with fake GitHub and fake verifier.** Cover offer rules (age, prerelease, draft, bad, older than seen, missing assets), download host and redirect rules, size limits, verification failures (each identity field wrong), unpack atomicity, wait-for-idle, `prepare` refusal backoff, switch record, watchdog rollback, two-failure bad marking, hand-install-meanwhile drop, update-time request refusal, settings off switches, Node-support gate, and the focus guard (injected command runner: restore rules, lease expiry, crash repair, already-strict, off switch, shutdown release). Prior art: the existing broker unit tests, which already run the real Broker against a fake extension over stdio.
- **Seam 3 — release tooling on real build output.** Build the release twice and require identical bytes; check manifest hashes, required files and version equality; run the verify script on a bundle made by the fake signer and on tampered ones; assert the workflow file's shape. The tar reader gets its own file for hostile archives (traversal, links, oversize, devices).
- **E2E.** `release-smoke`: a built release is installed by the installer into a temporary home and registered for a temporary Chrome profile, the real extension of that release loads, and the Broker reports ready with layout `release`. This is the one new e2e file; it uses the existing harness for the browser and profile.
- **Not unit-testable here and so manual gate items:** real Sigstore signing and the 0.0.1 → 0.0.2 update with a forced rollback; GNOME Wayland focus guard on a real session; Brave on macOS; the 6-hour wait.
- Unit files named by the Roadmap must exist and fail first, as in earlier phases: `install*`, `updater`, `update-*`, `tar`, `prepare`, `release-workflow`, `focus-guard`, plus `release-smoke`.
- No test is skipped, deleted or loosened to get green; a test that cannot run on a platform is skipped there with a stated reason.

## Out of Scope

- Anything beyond the frozen 1.0 specification; new ideas go to the post-1.0 list.
- Windows.
- README, SECURITY, CONTRIBUTING, the product site, the agent benchmark and the manual scripts (Phase 6).
- Private beta and the 1.0 release itself (Phase 7).
- Updating browsers, Node or ffmpeg, or installing any software other than browser-pact.
- Auto-update of an install made with `--dev`.
- Telemetry of any kind.

## Further Notes

- Order of work inside the phase: write all G5 tests first and make them fail only for missing features; then tar reader, release build and verification (they unblock the workflow and the updater); then installer and doctor; then the updater and prepare protocol; the focus guard and isolated Chrome are independent and can run in parallel with those.
- The updater only offers a release 6 hours after publication, so cut the throwaway releases early in the phase.
- Before this phase closes, check the hosted CI matrix for G2 to G4; this phase's release workflow can only be proven on the origin repository.

### Rehearsal results (2026-12-21)

- Release v0.0.1 and v0.0.2 built, attested and verified by the real workflow; the real v0.0.1 tarball verified against the pinned roots and installed.
- Update: with v0.0.2 six hours old, the 0.0.1 Broker downloaded, verified and unpacked it, switched `current` and `extension/`, the extension reloaded, reconnected as 0.0.2 and the Broker confirmed it (`badVersions` empty, switch record cleared).
- Rollback (no faulty release published): a hand-built 0.0.3 with a broken extension was switched in with the real watchdog. About 60 s later the watchdog restored 0.0.2 on `current` and `extension/` with `badVersions["0.0.3"] = 1`; a restarted browser reconnected as 0.0.2.
- Finding: Chrome disables an unpacked extension on reload when developer mode is off, which shows up as a rollback. The rehearsal profile needed developer mode on (as every real unpacked install does).
- Still open: the GNOME Wayland focus guard in a real session (Phase 6, ticket 16). Hosted CI and Brave on macOS have passed since.

