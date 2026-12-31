# Recording player: flat look, light and dark

Status: ready-for-agent
Blocked by: 01 (colour table in the Technical specification)

## What

Restyle the style block of `mcp/recording-player.html` with the spec's colours, following the system theme. The player stays one self-contained file with its current content policy, and loads nothing.

## Acceptance

- The player has a light and a dark theme. The video canvas stays dark in both.
- Playback marks, the current step and focus use `accent`.
- Drawn cursor, click rings and the WebM that is saved are unchanged.
- Looked at with steps and requests, and without any.
