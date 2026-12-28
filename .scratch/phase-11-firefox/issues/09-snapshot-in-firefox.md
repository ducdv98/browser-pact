# 09: Snapshot and frames

Status: done
Category: enhancement
Blocked by: 03, 08
Spec: [../spec.md](../spec.md)

## What to build

`browser_snapshot` and `browser_frames` in Firefox: the DOM walker in a BiDi sandbox, iframes including cross-origin ones, names from our own code, extended for the known gaps (the owner's decision after ticket 03), and refs that stay the same until the page navigates.

## Acceptance

- On the prototype's pages, no actionable element is missing apart from closed shadow roots and parts of native controls.
- Page code cannot change what the Snapshot reports by overriding globals.
- On the prototype's public pages, the known name gaps are closed: the "Full support" cells on the MDN page are kept and layout rows stay unnamed as in Chrome. The remaining name differences are written down.
- Refs are stable across snapshots; `root`, `scope` and `maxLines` behave as in Chrome.

## Comments

**2026-12-28, from ticket 03.** `dom-accessibility-api` did not help: the same elements, 188 more name mismatches, double the script. Names need the owner's decision before this starts.

**2026-12-28, owner.** Extend our own name code. No longer blocked on this.

**2026-12-28.** Built: `broker/firefox-walker.ts`, run by the Broker in a `browser-pact` sandbox after the extension approves. Compared with Chromium 161 on the prototype's pages (Firefox 162.0.2): local pages 1 of 203 elements absent (a closed shadow button); public pages 119 of 7,419 lines with a ref have no counterpart by role and name (prototype: 2,240 renamed, 21 absent). "Full support" appears 2,465 times in both browsers on the MDN page. Of the 119 public lines, 98 are renamed (the same role has a counterpart under another name) and 21 are absent: 16 spinbuttons and 5 picker buttons inside native date and time inputs on MDN. The 89 extra elements on react.dev are in off-screen `content-visibility: auto` blocks, which Chromium leaves out of its tree; setting them visible there brought its 28 Save buttons back. The remaining differences are listed in `docs/Firefox development.md`.

**2026-12-28.** Done locally: 291 unit tests, 17 real-Firefox tests and all 53 Chrome end-to-end files passed; hosted CI not run. Implemented and reviewed by Claude subagents. Holding a read during Pause is unit-tested only until ticket 10 adds Pause.
