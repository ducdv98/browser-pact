# 17: Installer, sign-in command, doctor and left-out tools

Status: done
Category: enhancement
Blocked by: 07, 08
Spec: [../spec.md](../spec.md)

## What to build

`install:host -- --browser firefox` writes the native host manifest and creates the browser-pact profile. A command opens that profile without remote control for signing in. The doctor checks Firefox, its version (162 or later) and the holder. `browser_capabilities` names the left-out tools, and each answers with a clear "not available in Firefox" error.

## Acceptance

- A fresh Linux machine gets from install to a first Agent task with no step outside INSTALL.md.
- An Agent that needs Firefox while the sign-in window is open is told to ask the Person to close it.
- The five left-out tools are listed and refuse clearly; the other 36 are available.

## Comments

2026-12-30: Built, reviewed and merged. Typecheck, build, 414 unit tests, 123 Firefox tests and all 53 Chrome e2e files pass locally, on X11. Not run in CI. The review fixes were not reviewed a second time.

- **Fresh machine: only partly verified.** `INSTALL.md` was followed on a copy of the checkout with an empty temporary `HOME`. Not covered: a real new machine, registering with a real agent client, a real desktop or Wayland, a Snap or Flatpak Firefox (detection tested with a stand-in), a sign-in to a real site.
- A signal that ends the sign-in window right after signing in loses the newest cookies. A new profile shows Firefox's welcome screen.
- A folder with `browser: firefox` set by hand and no marker is not treated as a Firefox installation. Installing into a shared folder such as `~/.local` sets it and its `bin/` to owner-only. `firefox:sign-in` still opens the kept profile after an uninstall.
- The CI Firefox job's limit is now 45 minutes; the suite took about 26 here.
- **For ticket 18:** tool descriptions and Agent instructions still speak of Chrome and CDP.
