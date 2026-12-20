# 09: Input deadline and navigation during input

**What to build:** One shared deadline object marked expired by its timer before answering; the full outcome table (`TIMEOUT`, `INPUT_INTERRUPTED` with `data.dispatched`, other codes with dispatched count, success when only gate restore runs late); 100 ms minimum permit left; re-ask every 400 ms up to about 3 s and never past the deadline; clean failure when a navigation happens during input.

**Blocked by:** 04

**Status:** ready-for-agent

- [ ] `input-deadline` and `navigate-input` e2e pass
- [ ] Unit `input-deadline` passes
- [ ] No step starts after the deadline expires
- [ ] Every document asked is revoked at the end of its step
