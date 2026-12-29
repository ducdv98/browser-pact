# 13: Screenshots, overview, side panel and Give-back note

Status: done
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

2026-12-29: Built, reviewed and merged. Typecheck, build, 346 unit tests, 98 Firefox tests and all 53 Chrome e2e files pass locally, on X11. Not run in CI. The review fixes were not reviewed a second time.

- **Owner: confirm the key.** The Firefox side panel shortcut is `Ctrl+Alt+Y`, not `Alt+Shift+R`: with `accesskey="r"` on the page, `Alt+Shift+R` moved the focus, sent 109 of the Agent's 300 characters into another field and opened nothing.
- Not in Firefox: restoring and forgetting Saved Spaces, "Notify me" and hand-off notifications, opening the side panel by a click on the Dock or Overview, the Repro, Network and Console views of the panel, recordings, pointing into closed shadow roots. The panel opens without keyboard focus.
- No test covers the 48 MiB image limit. Several later tests were never seen failing, among them Take over during a capture.
