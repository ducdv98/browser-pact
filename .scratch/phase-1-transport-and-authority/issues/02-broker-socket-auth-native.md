# 02: Broker: socket, authentication and native messaging

**What to build:** The Broker as the Person's machine sees it: Chrome starts it over native messaging, it serves one token-authenticated private unix socket, stamps every request with the connection's Agent key, issues reconnect proofs, routes events, and only one Broker per machine user serves.

Parent spec: `.scratch/phase-1-transport-and-authority/spec.md`.

**Blocked by:** 01

**Status:** done

- [x] Unit file `broker` passes against a fake extension over stdio
- [x] Auth checks run in the specified order with verbatim errors; unauthenticated sockets dropped after 5 s
- [x] 1 MB line and 4 MB buffer limits; only the 26 operations are forwarded
- [x] Token file 0600 (tightened if looser), folder 0700, socket 0600; token redacted in logs
- [x] Second Broker keeps its native port open and serves nothing; stale socket replaced; clean shutdown removes the socket
