# 17: Installer, sign-in command, doctor and left-out tools

Status: ready-for-agent
Category: enhancement
Blocked by: 07, 08
Spec: [../spec.md](../spec.md)

## What to build

`install:host -- --browser firefox` writes the native host manifest and creates the browser-pact profile. A command opens that profile without remote control for signing in. The doctor checks Firefox, its version (162 or later) and the holder. `browser_capabilities` names the left-out tools, and each answers with a clear "not available in Firefox" error.

## Acceptance

- A fresh Linux machine gets from install to a first Agent task with no step outside INSTALL.md.
- An Agent that needs Firefox while the sign-in window is open is told to ask the Person to close it.
- The five left-out tools are listed and refuse clearly; the other 36 are available.
