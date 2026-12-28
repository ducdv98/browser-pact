# 07: Session holder: start Firefox, hold the session, connect the broker

Status: done
Category: enhancement
Blocked by: 01, 06
Spec: [../spec.md](../spec.md)

## What to build

The new process from the spec: it starts Firefox with the browser-pact profile on a free loopback port, takes the BiDi session, installs the extension, and carries out what the broker sends. The first MCP server that needs Firefox starts it.

Record the decision as an ADR in `docs/adr/`: a separate holder, what protects it, and the limit against a hostile local process.

## Acceptance

- A second process is refused a session while the holder has it.
- If the holder cannot get the session, it ends Firefox and the tool says why.
- Only a broker started by that Firefox is accepted; the secret is on no disk and in no log.
- Several MCP servers asking at once give one holder and one Firefox.
- The holder exits when Firefox exits.
- The ADR is written.

## Comments

**2026-12-28.** Done. The holder is in `firefox/`, the MCP start function is `mcp/start-firefox.ts`, ADR 0003 records the decision. 272 unit tests, both Firefox tests and all 53 Chrome end-to-end files passed locally; hosted CI not run. No tool calls `ensureFirefox()` yet (ticket 08). Two Codex reviews; their findings on broker restart, large replies, process cleanup, the secret under `NODE_DEBUG`, timeout codes and concurrent starts were fixed.
