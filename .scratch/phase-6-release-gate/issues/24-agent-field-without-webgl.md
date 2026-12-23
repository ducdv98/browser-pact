# 24: The agent field is cheap without WebGL

**What to build:** In a Chrome without WebGL, a Space that an Agent drives costs little memory and processor time, and the agent field still looks as the Technical specification describes ("Agent field visuals").

**Blocked by:** None

**Status:** ready-for-agent

**What is known:** Ticket 07 measured it. `createCanvasRenderer` in `extension/src/agent-field-renderer.ts` draws about 18,000 arcs into 12 new `Path2D` objects per frame on the page's main thread. A Space on a static page, without any tool call, grew from 169 to 2690 MB in 36 s and used 24 s of processor time; with reduced motion it stayed under 180 MB and used under 1 s. A click took 559 ms instead of 225, slow typing 1040 instead of 182. On 2026-12-23 a page renderer passed 4 GB in a local browser test.

- [ ] A test fails on the old renderer and passes on the new one, for memory or for the work done per frame, without depending on the speed of the machine
- [ ] On the static page of ticket 07 the renderer's memory stays level for at least 60 s; the ticket records memory and processor time before and after
- [ ] Waves, ripples, trails, dot sizes, theme colours, the amber pause and the cleared Take over look the same as before; screenshots before and after were compared
- [ ] The WebGL renderer is unchanged, or the ticket says why not
- [ ] Reduced motion, hidden and paused fields still request no frames
- [ ] The times of click, type and snapshot from ticket 07's benchmark are recorded before and after
