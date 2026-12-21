# 04: Provenance verification and verify-release

**What to build:** One verification module, used by both the updater and a verify-release script: checks the Sigstore bundle against a pinned trust root, the certificate identity compared literally (workflow on tag ref, issuer, repository URL, ref, repository id, owner id, hosted runner), the SLSA statement naming the tarball and its hash, and the manifest against every file.

**Blocked by:** 02, 03

**Status:** done

- [x] Each wrong identity field is refused in unit tests, using a fake signer
- [x] A tampered tarball or manifest is refused
- [x] The verify script and the updater call the same code
- [x] Trust root and pinned ids live in one place
