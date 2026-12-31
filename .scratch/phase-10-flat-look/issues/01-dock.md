# Dock: flat look

Status: done
Blocked by: none

## What

Restyle the Dock and the tucked tab in `extension/src/dock-style.ts` as in the [spec](../spec.md): opaque `canvas`, a 1px `control` border, 6px corners, a faint shadow, buttons with 6px corners. Its size, layout, texts, dragging and tucking stay. The dark or light theme follows the system, not the page behind it.

## Acceptance

- The Dock stands out from a white, a black and a mid-grey page in both themes.
- The rule for reduced transparency goes if nothing is translucent any more; forced colours stay solid and usable.
- The contrast test in `tests/unit/dock-style.test.ts` covers the new colours, including control borders and the focus mark at 3:1.
- The overlay's hiding during captures and recording, the Shield and the edge are untouched.
- The **Look** line of the Dock in the Technical specification describes the new look, and the specification gets the spec's colour table.

## Comments

- 2026-12-31: the status line stays 13px, as in the approved mockup and as this ticket keeps the size; the 12px of the spec is for the panel, overview and player.
