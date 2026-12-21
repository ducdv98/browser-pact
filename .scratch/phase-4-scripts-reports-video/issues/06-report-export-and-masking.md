# 06: Report export and masking

**What to build:** `export` writes `report.md`, `report.json` and `step-N.png` per step into a guarded folder or the default under the state folder, in the exact layout of the Technical specification, with cURL header whitelist and cookie placeholder, credential masking, body truncation at 3000 characters and shortened token-like compared values. A script's `step()` feeds the report.

**Blocked by:** 05, 03

**Status:** resolved

- [ ] Exported bundle matches the layout and contains no credentials
- [ ] Export folder follows the path guard rules
- [ ] A `browser_run` script with `step()` produces report steps
- [ ] Report Markdown unit tests pass
