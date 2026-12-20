# 12: Drags

**What to build:** Pointer drags and native HTML5 drags: `Input.setInterceptDrags` only for the burst, remaining pointer steps skipped once a native drag is intercepted, native steps with the page's data, `kind` in the result, per-burst secret item and single admitted drop, human drop cancelled, `dragCancel` on abort, and cross-site iframe drags refused with `ELEMENT_NOT_ACTIONABLE`.

**Blocked by:** 05

**Status:** ready-for-agent

- [ ] Both drag kinds work on the test site, also into same-origin frames
- [ ] A cross-site iframe drag is refused before it starts or at the drop
- [ ] Drag interception is off after every burst
- [ ] Unit `drag-paths` passes
