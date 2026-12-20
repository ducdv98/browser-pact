# 03: Tracer bullet: `spaces_create` and `spaces_list` end to end

**What to build:** An Agent calls `spaces_create` and `spaces_list` through the real MCP server, Broker client, Broker and extension service worker, and gets a real unfocused Space window back. This slice builds the Broker client, the service worker's native connection with backoff and agent connect/disconnect, and a minimal Space registry.

Parent spec: `.scratch/phase-1-transport-and-authority/spec.md`.

**Blocked by:** 01, 02

**Status:** done

- [x] Unit file `broker-client` passes against a fake Broker
- [x] Client: lazy connect, reconnect on next request, 60 s timeout with `data.noReply`, pending requests fail with `EXTENSION_NOT_CONNECTED` on close, `extension` events
- [x] E2E: two Agents each create a Space; window opens unfocused; `SPACE_NAME_IN_USE` and empty-name `BAD_REQUEST` work
- [x] Other tools still return the not-implemented marker
