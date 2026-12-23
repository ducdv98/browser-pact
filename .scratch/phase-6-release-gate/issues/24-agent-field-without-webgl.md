# 24: The agent field is cheap without WebGL

**What to build:** In a Chrome without WebGL, a Space that an Agent drives costs little memory and processor time, and the agent field still looks as the Technical specification describes ("Agent field visuals").

**Blocked by:** None

**Status:** resolved

**What is known:** Ticket 07 measured it. `createCanvasRenderer` in `extension/src/agent-field-renderer.ts` draws about 18,000 arcs into 12 new `Path2D` objects per frame on the page's main thread. A Space on a static page, without any tool call, grew from 169 to 2690 MB in 36 s and used 24 s of processor time; with reduced motion it stayed under 180 MB and used under 1 s. A click took 559 ms instead of 225, slow typing 1040 instead of 182. On 2026-12-23 a page renderer passed 4 GB in a local browser test.

- [x] A test fails on the old renderer and passes on the new one, for memory or for the work done per frame, without depending on the speed of the machine (`tests/e2e/agent-field.test.ts`, "without WebGL the field draws round dots with little work per frame": it counts drawing objects and canvas calls per frame; the old renderer made 12 `Path2D` per frame, the new one none)
- [x] On the static page of ticket 07 the renderer's memory stays level for at least 60 s; the ticket records memory and processor time before and after (figures below: 172 to 174 MB for 75 s)
- [x] Waves, ripples, trails, dot sizes, theme colours, the amber pause and the cleared Take over look the same as before; screenshots before and after were compared (both builds drew the same moments with the same clock at scales 1, 1.5 and 2, on dark and light pages; pixels compared by script, pictures by eye for scale 1 dark and scale 2 light; the test above compares dots with true circles)
- [x] The WebGL renderer is unchanged, or the ticket says why not (only `createCanvasRenderer` changed)
- [x] Reduced motion, hidden and paused fields still request no frames (`agent-field.ts` is unchanged; counted in Chromium over 2 s: driving 53 draws, paused, reduced motion and hidden 0 draws and 0 frame requests)
- [x] The times of click, type and snapshot from ticket 07's benchmark are recorded before and after (figures below)

## Decisions for the owner to review

- **The fallback writes the dots into one reused pixel buffer and hands it to the canvas once per frame.** Each dot is a small precomputed circle, placed to 1/8 and sized to 1/32 of a device pixel. Alternative: canvas shapes or one `drawImage` per dot, which still record thousands of operations per frame; these were not measured. The buffer costs 4 bytes per device pixel for each open field (4 MB at 1280x757, 33 MB at 3840x2160). Undo: revert `createCanvasRenderer`.
- **Edges of dots are true circles.** Chrome's own edges of circles this small are uneven, so single pixels differ slightly and the field has 3 to 9% more ink in total. The 12 opacity steps are kept as they were.
- **Overlapping dots add up.** Before, two overlapping dots of the same opacity step were merged. It needs ripples that push neighbouring dots together, lasts a moment, and is how the WebGL renderer blends. Both reviews named it; it was kept, because merging would need a pass per step. Undo: keep the larger opacity instead of adding.

## Comments

### 2026-12-23: local figures, not gate evidence

Shared arm64 machine, headless Chromium 161 without WebGL, field of 1280x757 at scale 1.

| Static page, no tool call | Before (36.6 s) | After (75.7 s) |
| --- | --- | --- |
| Renderer memory | 465 to 2549 MB, still growing | 172 to 174 MB, level |
| Renderer processor time | 21.7 s (59% of a core) | 9.1 s (12% of a core) |
| GPU process processor time | 4.8 s (13%) | 12.2 s (16%) |

Ticket 07's benchmark, one full run of each build, medians in ms. Other work ran on the machine during the "before" run, but its figures are close to ticket 07's own three runs, except overhead (there 1.2 to 1.6).

| Measure | Before | After |
| --- | --- | --- |
| Overhead | 3.5 | 1.2 |
| Click | 612 | 230 |
| Navigating click | 832 | 246 |
| Wait | 82 | 70 |
| Snapshot | 92 | 29 |
| Type | 969 | 201 |
| Screenshot | 234 | 200 |
| Task | 15614 | 4989 |

Click and type are now close to ticket 07's figures with the drawing switched off (225 and 182). Most of the rest is the fixed pauses of ticket 25.

Pictures before and after, difference in opacity per inked pixel on a scale of 255: mean 1.0 to 1.7, largest 5 to 8 for waves and 22 to 63 for trails, presses and ripples (single edge pixels). The field after Take over is empty in both.
