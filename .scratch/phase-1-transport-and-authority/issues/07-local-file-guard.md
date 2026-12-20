# 07: Local-file guard

**What to build:** No route lets an Agent read the Person's disk: local URLs are refused in the MCP server and again in the extension, and a tab that reaches a local document by any other route is marked and refuses commands.

Parent spec: `.scratch/phase-1-transport-and-authority/spec.md`.

**Blocked by:** 05, 06

**Status:** done

- [x] E2E file `local-files` passes
- [x] `spaces_create`, `browser_tabs` new, `browser_navigate` and raw `Page.navigate` refuse every local scheme with the "serve a local folder over http" wording
- [x] Every debugger session pauses `file:` requests; Agent `Fetch.disable` restores only that pattern
- [x] A marked tab returns `LOCAL_FILE`, forwards no events and refuses a new debugger session until a non-local document loads
