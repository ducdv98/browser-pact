# 06: Build the extension for Firefox

Status: done
Category: enhancement
Blocked by: 02
Spec: [../spec.md](../spec.md)

## What to build

The build produces a Firefox extension from the same source: its manifest, a background event page, `sidebar_action`, and no `debugger` use. What Chrome-only APIs did is put behind small per-browser modules.

## Acceptance

- The Firefox build loads with `webExtension.install` without errors, and the overview page opens.
- The Chrome build and all its tests are unchanged.

## Comments

**2026-12-28, from ticket 02.** `storage.local` cannot be closed to content scripts (`setAccessLevel` is missing), and checkpoint recovery calls it first. `tabs.pendingUrl` and `downloads.finalUrl` are missing. The extension origin and add-on ID differ from Chrome's, which the overview and Dock sender checks assume.

**2026-12-28.** Done. `npm run build` also writes `dist/extension-firefox` from the same source; per-browser code is in `extension/src/browser/`. The add-on loads in Firefox 162 and connects to a native host; Space operations answer `UNSUPPORTED` until later tickets. The real-Firefox test is `tests/firefox/extension.smoke.ts`; ticket 08 adds its CI job and should fold it into one harness. 257 unit tests and all 53 Chrome end-to-end files passed locally; hosted CI not run.
