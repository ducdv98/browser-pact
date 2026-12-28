# 12: Drag, upload, dialogs and downloads

Status: ready-for-agent
Category: enhancement
Blocked by: 11
Spec: [../spec.md](../spec.md)

## What to build

`browser_drag` (pointer and native HTML5), `browser_upload`, `browser_dialog`, `browser_downloads`, with the same host file rules as today.

## Acceptance

- Their tests, including the file rules, pass against Firefox.
- A native drag of the Person cannot drop on the page while the Agent drags. If Firefox cannot do this, report it to the owner.
