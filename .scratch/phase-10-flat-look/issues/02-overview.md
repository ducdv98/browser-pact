# Spaces overview: flat look

Status: ready-for-agent
Blocked by: 01 (colour table in the Technical specification)

## What

Restyle `extension/src/overview/overview.css` (and markup only where the look needs it): a header bar on `rail`, filters as underlined tabs, preview cards with a `line` border and no glass, the dashed New Space card, Saved Spaces as rows separated by hairlines, and the card menu and dialog on opaque surfaces. Addresses in monospace.

## Acceptance

- The same controls, states and `data-testid`s; the state is still told by words, not only colour.
- The open overview still follows a change of the system theme.
- Filled actions remain visible with forced colours.
- Looked at with no Spaces, several Spaces, a long name and address, an open card menu and each dialog, at desktop and phone width.
- The Technical specification says how the overview looks, where it says so today.
