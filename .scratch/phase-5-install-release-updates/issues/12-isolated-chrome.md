# 12: Isolated Chrome

**What to build:** `node scripts/isolated-chrome.mjs <name>` starts a separate browser with its own profile and state folder, extension installed, Broker registered inside the profile, controlled over a pipe held by the launcher (no TCP port), exiting with the launcher, printing the `claude mcp add` command. Options `--browser`, `--headless`, `--url`; Brave handled on Linux and refused on macOS.

**Blocked by:** 05

**Status:** done

- [x] Nothing is shared with the Person's profile
- [x] No debugging port is opened
- [x] Brave refusal on macOS and Linux folder handling work
- [x] Starts headless and the Broker reports ready
