# Re-record the demo video, poster and README image

Status: ready-for-agent
Blocked by: 01, 05

## What

The demo video and `docs/images/agent-driving.png` show the frosted Dock. Record them again with `tests/e2e/demo-video.ts`, with the same steps and captions.

## Acceptance

- `tests/e2e/demo-video.test.ts` passes.
- Frames of the new video were compared with the old one: only the look differs.
- The README image and its alt text match what the Dock shows.
