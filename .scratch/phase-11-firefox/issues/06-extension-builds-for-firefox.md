# 06: Build the extension for Firefox

Status: ready-for-agent
Category: enhancement
Blocked by: 02
Spec: [../spec.md](../spec.md)

## What to build

The build produces a Firefox extension from the same source: its manifest, a background event page, `sidebar_action`, and no `debugger` use. What Chrome-only APIs did is put behind small per-browser modules.

## Acceptance

- The Firefox build loads with `webExtension.install` without errors, and the overview page opens.
- The Chrome build and all its tests are unchanged.
