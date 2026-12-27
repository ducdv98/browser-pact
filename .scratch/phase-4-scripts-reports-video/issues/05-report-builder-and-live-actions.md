# 05: Report builder and live report actions

**What to build:** `browser_report` `start`, `step`, `note`, `update` and `get` on a tab, built by a pure report module: automatic environment fields, requests listed, counted, collapsed or ignored per the rules, facts kept apart from the Agent's claims, requests referred to by id only, and the 60 step, 200 action and 5 key-request limits.

**Blocked by:** 01, 02

**Status:** resolved

- [x] Reproducing a demo-shop bug yields steps with the failing request as a key request
- [x] `get` returns the draft with request ids and Markdown
- [x] Limits and request classification are enforced
- [x] `report` unit tests for builder behaviour pass
