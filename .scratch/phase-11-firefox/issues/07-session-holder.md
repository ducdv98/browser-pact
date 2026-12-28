# 07: Session holder: start Firefox, hold the session, connect the broker

Status: ready-for-agent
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
