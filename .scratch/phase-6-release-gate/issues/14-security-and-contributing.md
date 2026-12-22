# 14: SECURITY, CONTRIBUTING and licence in the release

**What to build:** A security researcher can report a problem in private, a contributor knows the rules before starting, and every release carries its licence.

**Blocked by:** 13 (README and document checks)

**Status:** resolved

- [x] SECURITY covers private reporting through GitHub, supported versions, the threat model in short, what is out of scope, and how to verify a release's provenance
- [x] No personal email address is published
- [x] The provenance steps are tried against a real published release
- [x] CONTRIBUTING covers requirements, build, unit and e2e commands, the test rules, the gates and the feature freeze
- [x] The release file contains the licence, and a test checks it
- [x] The document checks of ticket 13 cover both files

**Note:** Turning on private vulnerability reporting is a repository setting and needs the owner's approval.

## Evidence

- `tests/unit/documents.test.ts` checks the sections and key commands of `SECURITY.md` and `CONTRIBUTING.md`, their links and npm commands, the links to them in the README, that no document holds an email address, and that `CONTRIBUTING.md` names only the pinned Chrome version. The tests failed before the files existed, and the email test failed with an address added on purpose.
- `tests/unit/release-workflow.test.ts` builds the tarball and compares its `LICENSE` with the one in the repository. It failed before `scripts/build-release.ts` was changed. `tests/e2e/release-smoke.test.ts` passes with the new tarball in Chromium on Linux arm64.
- **Provenance, tried on 2026-12-22 against the published v0.0.2.** The commands in `SECURITY.md` were run as written, from download to `diff`. `gh attestation verify` (CLI 2.100.0, without a login) exited with 0, and `scripts/verify-release.mjs` printed `Verified browser-pact 0.0.2.` A changed tarball and a wrong tag were refused by both. For the `diff` step the published files were installed in a temporary folder with the updater's own unpack code, not by a running updater.
- Not run here: `npm run test:e2e -- take-over.test.ts` as a whole (browser tests on this machine go through another command). Its build step ran, and it refused a file name that does not exist.

## Decisions for the owner to review

- **Only the newest release gets security fixes.** Alternative: also fix older versions. Why: the updater only moves forward, and there is one line of releases. Undo: edit "Supported versions".
- **No promised response time and no bounty.** Alternative: name a number of days. Why: only the owner can make that promise. Undo: edit the last line of "Report a vulnerability".
- **If the private form is missing, the document asks for a public issue without details.** Alternative: give no other way. Why: the form does not work until the setting is on, and no email address may be published. Undo: remove the sentence.
- **Programs under the Person's own user account are out of scope.** The specification says that other local processes must not drive the browser, but such a program can read the token file. Alternative: promise more than the file permissions give. Undo: remove the line under "Out of scope".
- **Getting around the limits on `browser_run` scripts is out of scope**, because the specification says that they are not a security sandbox. Undo: move the line to the list of vulnerabilities.
- **Contributions come under the MIT licence, with no separate agreement to sign.** Undo: edit "Licence" in `CONTRIBUTING.md`.

## Left for the owner

- **Turn on private vulnerability reporting** (repository Settings, under the security settings). It was off on 2026-12-22 (`gh api repos/ducdv98/browser-pact/private-vulnerability-reporting` gave `"enabled": false`). Until then the link in `SECURITY.md` does not work for a researcher. Then open the link with an account that is not a maintainer.
- The published releases v0.0.1 and v0.0.2 have no licence file, and v0.0.2 names its licence as `UNLICENSED`. The next release has the file.

## Found on the way, not fixed here

- **`browser_network` does not mask passwords in multipart form bodies or in base64-encoded response bodies.** `maskCredentials` in `shared/credential-mask.ts` returned both unchanged when tried. The specification promises masking in form bodies. The same file has a masker for multipart bodies, which `browser_network` does not use. This needs its own ticket.
- **The tarball has no licence notices of the libraries bundled into it**, such as zod (MIT) and the Sigstore packages (Apache-2.0). `scripts/build-release.ts` also drops their licence comments. Those licences ask for their text to be passed on. This needs its own ticket before the release candidate.
