# 02: Check: Space windows, side panel and captures with Firefox's extension APIs

Status: done
Category: enhancement
Blocked by: none
Spec: [../spec.md](../spec.md)

## What to build

A throwaway check, on a `prototype/` branch, of what the extension needs and Chrome-only APIs give today: opening a Space window without taking focus, tab groups, opening the side panel with `sidebar_action`, previews and captures without offscreen documents, and a background event page that stays alive while Spaces exist.

## Acceptance

- Each item is written down in `notes.md` as works, works differently (how) or missing.
- For each missing item, what the Person would see instead is proposed to the owner.

## Comments

**2026-12-28.** Recorded in [../notes.md](../notes.md); branch `prototype/firefox-window-apis`, `probes/FINDINGS.md`. The proposals there wait for the owner, most of all on new windows taking focus.
