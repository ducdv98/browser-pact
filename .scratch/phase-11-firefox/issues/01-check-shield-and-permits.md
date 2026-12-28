# 01: Check: the Shield and permits work as an extension in Firefox

Status: done
Category: enhancement
Blocked by: none
Spec: [../spec.md](../spec.md)

## What to build

A throwaway check, on a `prototype/` branch. Load the Shield and overlay as an extension content script with `webExtension.install`, and drive permits over the real path: a local process to the native host to the extension, and back to a process that holds the BiDi session. Use the harness on `prototype/firefox-gate`.

## Acceptance

- The Person's input (XTEST) is kept out as in the first prototype, with the overlay's closed shadow root and top layer.
- With permits over the longer path, all Agent keys land during an input race, no Person input reaches the page, and lost clicks are counted and detectable.
- The time added per input step is measured and written down.
- A way to tell input that Firefox dropped while its own dialog covered the tab is found, or written down as not found.
- If the answer is no, stop and report to the owner before any ticket that depends on this one.

## Comments

**2026-12-28.** Yes to every line, with one design change: a click is one step under one permit, not move, press and release. Branch `prototype/firefox-extension-shield`, `probes/FINDINGS.md`. Numbers are in [../notes.md](../notes.md). Codex wrote the probes and stopped on a provider filter; Claude ran them.
