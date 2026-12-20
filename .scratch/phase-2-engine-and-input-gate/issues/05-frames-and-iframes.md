# 05: Frame routing and iframes

**What to build:** Clicks and snapshots work in same-origin and cross-site iframes: destination hit-test through shadow roots and iframe content boxes (2D transforms), frame identification by document id, permit only in the destination document, paint acknowledgement before inert, snapshot stitching at each `<iframe>`, and `browser_frames` with session ids, owner refs and names.

**Blocked by:** 03, 04

**Status:** ready-for-agent

- [ ] `iframes` e2e passes (search order, refs across snapshots, cross-site frames, shadow roots, `text=` rules)
- [ ] Unit `frame-input-routing` passes
- [ ] `browser_frames` lists out-of-process frames with owner refs
- [ ] Only the destination document holds a permit during a step
