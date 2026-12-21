# 05: Installer, layout and native host registration

**What to build:** `npm run install:host` writes the installed layout (token, run folder, versions with managed marker, `current` symlink, stable extension folder with `release.json`, launcher, recovery script, settings, logs, reports, recordings, captures), registers the native host for Chrome, Brave, Edge or Chromium or `--host-dir`, writes `.mcp.json`, prints the Load unpacked step and the `claude mcp add` command. Has `--home`, `--dev` and `--uninstall`, takes the update lock, warns when several browsers are registered and refuses unmanaged targets before writing.

**Blocked by:** 01

**Status:** done

- [x] Planner decides every refusal before any write; refusals leave nothing behind
- [x] Owner-only modes; token kept on re-run; re-run switches `current` atomically
- [x] Host folder per platform and browser, Brave included; `--host-dir` overrides `--browser` and is refused with `--user-data-dir`
- [x] `--dev` and `--uninstall` behave as specified; snap Chromium is flagged
- [x] `install*` unit tests pass
