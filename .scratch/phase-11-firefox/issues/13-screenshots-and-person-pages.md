# 13: Screenshots, overview, side panel and Give-back note

Status: ready-for-agent
Category: enhancement
Blocked by: 02, 11
Spec: [../spec.md](../spec.md)

## What to build

`browser_screenshot`, the overview previews, the side panel, and the Give-back note with element pointers, in Firefox, as far as ticket 02 showed possible.

## Acceptance

- Their tests pass against Firefox.
- Screenshots hide the overlay unless asked, and hide nothing else.
- A page cannot read the draft note or create one.

## Comments

**2026-12-28, from ticket 02.** The sidebar opens only from the toolbar button or `Alt+Shift+R`, not from the Dock or overview. Captures work with `tabs.captureTab` in PNG or JPEG, not WebP.

**2026-12-28, from ticket 07.** A reply from Firefox over 4 MiB fails that request; large screenshots need to stay under it or be sent in parts.
