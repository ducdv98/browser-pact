# 09: Snapshot and frames

Status: ready-for-agent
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
