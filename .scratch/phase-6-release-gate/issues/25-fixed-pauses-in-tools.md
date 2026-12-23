# 25: Tool calls do not wait longer than they need

**What to build:** Click, type and screenshot meet their performance targets, or the targets and the rules that make them impossible are brought into agreement.

**Blocked by:** 03 (Phase 2 follow-ups), 07 (Scripted benchmark), 24 (The agent field is cheap without WebGL)

**Status:** ready-for-agent

**What is known:** Found by ticket 07. In `mcp/phase-two-tools.ts`, `browser_click` always waits 60 ms and then 100 ms, `browser_type` 100 ms, and `browser_screenshot` waits for 120 ms without page changes. The click target is 30 ms. The 100 ms wait serves the rule that an HTML modal is reported if it opens within 100 ms after the action, so the Technical specification contradicts its own target.

- [ ] Each fixed pause is removed, shortened or replaced by an event, or the ticket says what it protects
- [ ] The modal rule and the click target in the Technical specification agree; the choice is listed for the owner
- [ ] No test is loosened
- [ ] The benchmark's figures before and after are recorded
