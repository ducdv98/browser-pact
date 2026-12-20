# 10: Waits, settle and receipts

**What to build:** `browser_wait` with all conditions across frames, `waitForText` that counts only action-caused text ("The action ran" on timeout), settle (120 ms quiet, at most 1.5 s, 150 ms in-flight rule), and action receipts in the specified order: requests list with redaction, `telemetry`, `navigated`, `modal`, `popups`, `dialog`, `state`, url/title only when changed, and `snapshot: true` or `snapshot skipped`.

**Blocked by:** 03, 04

**Status:** ready-for-agent

- [ ] `results` e2e passes
- [ ] Unit `receipt` passes (URL redaction, request filtering, telemetry hosts)
- [ ] Wait timeouts name the condition still false
- [ ] Take over ends a wait with `USER_IN_CONTROL`
