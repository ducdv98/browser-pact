# 06: Doctor and INSTALL.md for agents

**What to build:** `npm run doctor` prints ok or fail with a next step for each check (platform and display, Node, each browser and version, dependencies, token mode, launcher per browser, installed release or built extension, extension connected via the Broker, serving browser, updater state) and exits non-zero on failure. `INSTALL.md` tells a coding Agent how to set up with exact checks, no sudo or extra installs without asking, never touching the profile, waiting for doctor, then asking for an Agent restart.

**Blocked by:** 05

**Status:** done

- [x] Every failed check names the fix
- [x] Accepts `--browser`, `--host-dir`, `--home`; exit status reflects result
- [x] Browser path override variables honoured
- [x] INSTALL.md covers every rule in the spec
