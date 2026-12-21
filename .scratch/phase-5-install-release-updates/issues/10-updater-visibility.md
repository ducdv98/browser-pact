# 10: Updater visibility and compatibility

**What to build:** The Overview shows updater state; requests during a switch fail with `EXTENSION_NOT_CONNECTED` and the specified message; an MCP server started before an update keeps working on the previous protocol and shows a one-time notice; the Broker accepts the current and previous protocol and honours a raised minimum from the manifest.

**Blocked by:** 09

**Status:** done

- [x] Overview shows each updater state including off with reason
- [x] Switch-time error message matches the spec
- [x] N-1 client keeps working and gets one notice
- [x] Protocol minimum from the manifest is enforced
