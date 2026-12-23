# 22: Licence notices of bundled libraries

**What to build:** The release holds the copyright and licence notices of every library bundled in it, as their licences (MIT, Apache-2.0 and others) require.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] The release tarball holds one file with the notices of every library whose code is in a bundle, made by the build from what was really bundled and not from a list kept by hand
- [x] The build fails when a bundled library has no licence text, or one that is not on a short allowed list
- [x] The updater and installer accept the new file, and the reproducible-build and provenance checks still pass
- [x] A test on a built tarball proves it
- [x] README or CONTRIBUTING says where the notices are

## Evidence

- `tests/unit/release-workflow.test.ts` builds the tarball and compares the libraries in `THIRD-PARTY-NOTICES.txt` with those named in the bundles themselves (the bundler writes the path of each source file above its code). The same test passes the tarball through the updater's `verifyRelease` with a fixture signature, installs it, and reads the notices from the installed version. It failed before the build was changed.
- More tests there cover nested versions, `NOTICE` files, copyright lines in source files, a library without a licence file, and the refusals: no text, an empty, cut-off or unrelated text, a licence that is not allowed or not named, and a file from outside the project.
- The release now builds the extension in a fresh folder. Before, a file that an earlier build left in `dist/extension` got into the tarball; the reproducibility test covers it.
- The build itself was seen to fail, in a copy, with the licence file of `ajv` removed, and with a GPL library imported only by the extension panel. The extension bundles no library today, but its bundles are checked too.
- **An installed version can update to a release with the new file.** The code of tag v0.0.2 ran its own updater against a tarball built from this change with version 0.0.3. It downloaded, verified, switched and confirmed, and the notices were in `current/`. The signature and GitHub were the fixtures of the unit tests; the archive, manifest and file checks were real. The updater needs no list of known names: every file must be in the manifest, and the manifest lists the new one.
- Reproducible: the existing test that builds twice and compares the bytes passes. `tests/e2e/release-smoke.test.ts` passes in Chromium on Linux arm64.
- Not run: the release workflow and real signing, which need a pushed tag.

## Decisions for the owner to review

- **`@sigstore/verify` 4.1.5 is published without a licence file.** Its text comes from `@sigstore/bundle`, a bundled library that names the same repository and the same licence, and the notices say so. Alternatives: keep a copy of the text in this repository, or fail the build, which would block every release. Why: no list kept by hand, and a library without a text still fails the build unless a bundled library of the same repository and licence has one. Undo: remove the sibling lookup in `scripts/licence-notices.ts`.
- **Allowed licences: MIT, ISC, BSD-3-Clause and Apache-2.0**, the four in use today. Undo: edit the list in `scripts/licence-notices.ts`.
- **Copyright lines and named licences in the comments of bundled source files are added** ("Named in its source files"), because the bundler drops comments. Alternative: only the licence files. Why: the text borrowed for `@sigstore/verify` names 2023, its own files also 2025 and 2026. Undo: remove `creditLines`.
- **Only libraries whose code is in a bundle are listed**, not all installed packages. Undo: drop the `bytesInOutput` condition.
- **No new dependency**: the bundler's own report and the packages' own files are enough.

## Left for the owner

- **Code that zod adapted from others.** zod's bundled files say that one function comes from valibot (MIT) and one from a public gist (Apache-2.0), and link to a Stack Overflow answer for a third. zod does not ship those authors' copyright notices or licence texts, so the build cannot collect them. The notices repeat the first two comments, but not the authors' notices, and not the link. The ticket is resolved for bundled libraries; decide whether these pieces need notices added by hand.
- The licence check looks for words at the start and the end of the text. It finds a missing, wrong or cut-off file, not one with its middle removed.
