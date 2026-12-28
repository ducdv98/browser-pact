# 04: Check by hand: a real desktop and signing in

Status: ready-for-human
Category: enhancement
Blocked by: none
Spec: [../spec.md](../spec.md)

## What to build

On a Linux desktop with a window manager and Wayland, the owner runs the Shield probe with a real mouse and keyboard, then signs in to sites they use in a profile opened without remote control, closes it, and opens it again with remote control.

The agent prepares the two commands and a short list of what to try.

## Acceptance

- Written down: whether real input was kept out, and for each site whether the sign-in was still there and the site still worked.

- If the answer is no, stop and report to the owner before any ticket that depends on this one.

## Comments

**2026-12-28.** Commands and checklist are ready: branch `prototype/firefox-desktop-check`, `.scratch/phase-11-firefox/probes/DESKTOP.md`. Run on a virtual display only; waiting for the owner's run.
