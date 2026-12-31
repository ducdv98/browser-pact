# Product site: publication layout

Status: ready-for-agent
Blocked by: 01 (the sample Dock matches the real one)

## What

Rebuild the look of `site/index.html` and `site/site.css` as the spec's **Product site** decision and the mockup show. At narrow widths the columns become one, with the video and pitch first. The sample Dock matches the real Dock. The demo edge and dot field on the page keep working.

## Acceptance

- All text of today's site is there, and the reading and keyboard order make sense at both widths.
- The caption never covers the video or its controls.
- `tests/e2e/site.test.ts` passes, with the blur assertions replaced by ones for opaque surfaces. Its checks for contrast, large text, keyboard order, reduced motion and requests to other hosts stay.
- Both themes, at 1280px, 390px and 320px.
