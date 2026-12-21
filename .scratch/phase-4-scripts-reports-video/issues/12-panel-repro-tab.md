# 12: Panel Repro tab

**What to build:** The Repro tab shows the report as it is built (steps, requests with status, time and purpose, compared values, likely cause) via `panel.report`. Copy bug report copies the Markdown; Save as evidence sends the `panel` event `save-report` so the Agent's server exports the report.

**Blocked by:** 11, 05

**Status:** resolved

- [ ] Repro tab updates as the Agent adds steps
- [ ] Copy bug report puts the Markdown on the clipboard
- [ ] Save as evidence results in an exported bundle
