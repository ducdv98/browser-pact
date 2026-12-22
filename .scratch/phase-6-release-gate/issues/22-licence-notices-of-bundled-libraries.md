# 22: Licence notices of bundled libraries

**What to build:** The release holds the copyright and licence notices of every library bundled in it, as their licences (MIT, Apache-2.0 and others) require.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] The release tarball holds one file with the notices of every library whose code is in a bundle, made by the build from what was really bundled and not from a list kept by hand
- [ ] The build fails when a bundled library has no licence text, or one that is not on a short allowed list
- [ ] The updater and installer accept the new file, and the reproducible-build and provenance checks still pass
- [ ] A test on a built tarball proves it
- [ ] README or CONTRIBUTING says where the notices are
