# Flat look

Status: ready-for-agent

## Problem

The frosted-glass look (translucent surfaces, blur, gradients, large round corners, pill buttons) is to be replaced by a calmer, denser, flat one. What browser-pact does stays the same.

## Decisions (owner, 2026-12-31)

- **Surfaces:** the Dock and overlay, the Spaces overview, the side panel, the recording player and the product site.
- **Flat:** opaque surfaces, 1px borders, 6px corners (4px for small marks). No translucency, blur, gradients or pill buttons. Only what lies over something else (the Dock, a menu, a dialog) may have a faint shadow.
- **Signals stay:** the red and amber edge, the dot field, the red Agent cursor, the toolbar badge colours and the product icon do not change.
- **Colour meanings:** teal marks links, selection and focus. Stop and other destructive actions are red text. The main action is filled with the text colour.
- **Themes:** light and dark follow the system. No switch. The recording player gets a light theme.
- **Type:** in the extension and the player, controls are 13px and secondary labels 12px, with monospace for addresses, timestamps and request data. The product site keeps its larger reading size.
- **Behaviour:** every control, label, state, `data-testid` and Dock behaviour stays. No new features. The overview keeps its preview cards.
- **Product site:** a publication layout with dotted vertical rules, three columns (who has the page; the video and pitch; installing), and a dark caption under the video, never over it. All the text of today's site stays.
- **Release:** commits stay local; no push or release until the owner asks. The release would be 1.1.0.

## Colours

Light and dark, under these names (without a prefix):

| Name | Light | Dark | Use |
| --- | --- | --- | --- |
| `canvas` | `#f6f7f3` | `#101415` | page and Dock |
| `rail` | `#eef0eb` | `#15191a` | headers, preview placeholders |
| `selected` | `#e4e8e2` | `#252b2b` | hover, selected row |
| `inset` | `#fafbf8` | `#0d1011` | text entry and output |
| `line` | `#d9ded6` | `#292f2e` | hairlines |
| `control` | `#788279` | `#75817b` | borders of controls |
| `text` | `#202722` | `#dde3df` | text, fill of the main action |
| `muted` | `#565f58` | `#9da7a2` | secondary text |
| `accent` | `#21635b` | `#9bc6b9` | links, selection, focus |
| `warning` | `#894910` | `#e6b784` | paused, needs you |
| `error` | `#a23e35` | `#eb9181` | failures, destructive actions |
| `success` | `#106953` | `#7fc7ad` | driving |

The product site uses its own `canvas` (`#eef0ea` / `#121413`), `text` (`#0b0d0b` / `#f6fff5`), `muted` (`#61655f` / `#989a99`) and `accent` (`#005050` / `#94d7cc`).

Fonts are the system's: `system-ui, -apple-system, "Segoe UI", sans-serif` and `ui-monospace, Consolas, Menlo, monospace`. Nothing is loaded from elsewhere.

## Mockup

The approved mockup is on the local branch `prototype/redesign`: `git show prototype/redesign:.scratch/redesign/mockup.src.html`. It shows the look, not the code to copy. It does not show the player, the dialogs, the card menu, the Repro view or the whole site; those follow the decisions above. Where it differs from a ticket or from today's controls, today's controls win.

## Acceptance

- Unit and end-to-end tests pass. No test is skipped or deleted. Assertions that describe the frosted look (blur, translucent fill) are replaced by ones that describe the flat look; contrast, keyboard, forced-colours and behaviour checks stay at least as strict.
- Text has a contrast of at least 4.5:1, and borders of controls and focus marks at least 3:1, in both themes.
- With forced colours every surface still works.
- No surface scrolls sideways at 320px (the site and overview at phone width, the side panel at its narrowest).
- Each ticket ends with screenshots in both themes, looked at before it is marked done.

## Out of scope

New features, an overview sidebar or table rows, a theme switch, changes to the edge, cursor or dot field, and the version bump.
