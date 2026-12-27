# Polish for 1.0.0

Status: ready-for-agent

## Problem

The product looks unfinished: the icon is a placeholder square, the overview and side panel have no favicon, and the Dock shows plain grey buttons beside a finished red edge and Agent cursor.

## Decisions (owner, 2026-12-27)

- **Icon:** "Overlap": two circles, mint `#C7E4E5` (the Person) and red `#E5484D` (the Agent), with a white overlap, on a dark `#202929` rounded square. At small sizes the overlap is drawn larger so that it can still be seen.
- **Style:** frosted glass. Translucent, blurred surfaces with a light top highlight and rim, pill-shaped controls, soft shadow.
  - Light fill `rgba(239,245,242,0.86)`, ink `#202929`, quiet text `#4C5D57`. Dark fill `rgba(23,35,41,0.86)`, ink `#F3F2ED`, quiet text `#C2D2D0`. Blur 12 px.
  - The main action is filled with the ink colour. Stop has red text.
  - Dense content sits on solid surfaces.
  - With reduced transparency or forced colours, surfaces are solid. With reduced motion, nothing moves.
  - No live refraction.
  - System font.
- **Surfaces:** Dock, overview, side panel, product site; then the demo video and README images.
- **Looks and wording only.** No new control or behaviour. The red edge, Agent cursor, ripples and dots keep their design.
- **Checks:** automated CI only, no manual testing. The owner approves from before-and-after screenshots.
- **Release:** 1.0.0 for macOS and Linux follows the owner's approval. There is no beta period. G6 and G7 are waived by the owner and are not recorded as passed. Windows support comes after 1.0.0.

## Acceptance

- Unit and end-to-end tests pass. No test is skipped, deleted or loosened.
- Text has a contrast of at least 4.5:1 on light, dark and busy page content behind the Dock.
- Every button keeps its name for a screen reader and a visible focus ring.
- The Technical specification says what was built where it differs.

## Out of scope

New features, Windows, the manual scripts, the fresh-machine installs, the benchmarks.
