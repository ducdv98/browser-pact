# 03: Reproducible release tarball and manifest

**What to build:** `npm run build:release` writes `browser-pact-X.Y.Z.tar.gz` with fixed order and mtime, relative paths, no top folder, and a `manifest.json` (name, version, protocol min and max, SHA-256 of every other file). It contains the Broker, MCP server, script runner, recording player, recovery script and extension.

**Blocked by:** 02

**Status:** done

- [x] Building twice gives identical bytes
- [x] Manifest lists every other file with its hash and required files are present
- [x] Release version equals the tag version
