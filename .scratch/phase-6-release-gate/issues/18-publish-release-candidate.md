# 18: Publish release candidate v0.9.0

**What to build:** The release candidate is built, attested, verified and published by the same workflow that will publish 1.0.

**Blocked by:** 01 (Flaky e2e files on hosted CI), 02 (Hosted CI matrix green), 03 (Phase 2 follow-ups: permits, deadlines, routing and races), 04 (Phase 2 follow-ups: focus, blocked input, `waitForText` and capture), 06 (Map tested areas to test files), 08 (Benchmark on the fixed CI machine), 44 (The speed targets and the hosted machine agree), 09 (Real-Agent benchmark), 11 (Manual scripts: control, side panel and recording), 14 (SECURITY, CONTRIBUTING and licence in the release), 15 (Product site and its manual script), 16 (Focus guard in a real GNOME Wayland session), 17 (Fresh-machine install trial), 20 (MCP server log and the isolated profile folder), 21 (Credential masking in multipart and base64 bodies), 22 (Licence notices of bundled libraries), 23 (One click on the Dock works while the Agent types), 24 (The agent field is cheap without WebGL), 25 (Tool calls do not wait longer than they need), 26 (The Agent receives all of our instructions), 27 (Input gate: findings of the review after ticket 03), 28 (File rules hold for links and folders, and the isolated launcher ends), 29 (Pause goes on at Resume, and Take over is always told as such), 30 (An Agent's click does not take the Person's focus on Linux), 31 (A recording shows the page and not the overlay), 32 (What the page does after an action is told truthfully, and no page can hold a tool), 33 (The focus is given back only when an Agent's press took it), 34 (The Agent can use a frame that the page wrote itself), 35 (No click lands on a page the Agent has not seen, and its own navigation is not told as the page's), 36 (A page that comes back from the browser's memory works, and keeps the Person's input out), 37 (A pause keeps the order of calls, and each answer says truly what was sent), 38 (A lost connection does not hide what was sent, and waiting for a text does not slow a page down), 39 (The tests pass on hosted Linux desktops), 40 (The tests pass on hosted Brave), 41 (The tests pass on hosted macOS, and every job ends well inside its limit), 42 (A click on a native list works on macOS), 43 (A covered window keeps giving pictures on X11)

**Status:** ready-for-human (published 2026-12-27; the last box is a rule for a later fix)

- [x] The owner approves the publication before the tag is pushed
- [x] The version is 0.9.0 everywhere, as a normal release and not a prerelease, so that it can update to 1.0.0
- [x] The full CI matrix passes on the exact commit that is tagged
- [x] All four workflow jobs pass, and the published file verifies against the pinned roots
- [ ] If the candidate has to be fixed, the next one is v0.9.1; a published tag is never moved

**Note:** Pushing the tag publishes a public release.

## Published, 2026-12-27

- Tag `v0.9.0` on 3e33c85. Full CI: run 52097849304, 31 jobs, green (one macOS job was run again because it got no machine).
- Release run 52115287377: build, attest, verify and publish passed. `scripts/verify-release.mjs v0.9.0` and `gh attestation verify` accept the downloaded file.
- The owner approved publishing before real-machine testing, so before several tickets in "Blocked by" were closed (among them 09, 16 and 17).
