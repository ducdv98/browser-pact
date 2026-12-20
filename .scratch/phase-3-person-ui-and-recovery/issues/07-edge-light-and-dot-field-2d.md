# 07: Edge light and dot field (2D)

**What to build:** Add the edge layer (red while the Agent drives, amber when paused, none otherwise) and the Canvas 2D dot field in the specified layer order and top-layer popover, drawn by the top frame only: trail reveal, click ripples, ambient waves, pause freeze with amber tint, take-over fade, reduced motion (live changes included). Settled, paused-static, reduced-motion and hidden fields request no frames. Visuals cause no page events.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] Edge colour follows control state
- [ ] Ripple appears on relayed mousePressed
- [ ] Pause and take-over visuals as specified
- [ ] Reduced motion gives a static field and reacts to changes live
- [ ] Subframes draw nothing; overlay stays above modal and fullscreen content
- [ ] Field maths units and the matching parts of `agent-field` pass
