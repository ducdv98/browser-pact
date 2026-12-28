# 05: Move Chrome behind a browser-driver interface

Status: ready-for-agent
Category: enhancement
Blocked by: none
Spec: [../spec.md](../spec.md)

## What to build

The tools stop speaking Chrome's protocol directly. They use one browser-driver interface, and today's Chrome code becomes its first implementation. No behaviour changes.

`browser_cdp`, `browser_trace`, `browser_debug`, `browser_events` and `browser_record` stay outside the interface, as things the Chrome driver offers and others may not.

Record the decision as an ADR in `docs/adr/`: one driver interface with two implementations, not a translation of Chrome's protocol.

## Acceptance

- All existing unit and end-to-end tests pass unchanged.
- Nothing outside the Chrome driver and the Chrome-only tools names a Chrome protocol method.
- The ADR is written.
