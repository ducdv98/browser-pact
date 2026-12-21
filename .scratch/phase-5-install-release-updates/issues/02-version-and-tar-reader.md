# 02: Version constant and safe tar reader

**What to build:** One shared version constant kept equal to the package and extension manifest versions by a unit test, and a tar reader that reads a release archive and refuses anything but plain files and directories with safe relative paths. A maintainer can read a tarball and trust its entries.

**Blocked by:** 01

**Status:** done

- [x] Version equality test fails if any of the three versions differ
- [x] Absolute paths, parent references, links, devices and oversize archives (32 MB unpacked) are refused
- [x] Inflate runs off the main thread
- [x] `tar` unit tests pass
