/** Longest wait for a frame. Chrome draws a covered window rarely, or not at all. */
const PAINT_LIMIT_MS = 500;

/** Resolves once the page has painted, or after the limit when Chrome is not drawing it. */
export const nextPaint = () => new Promise<void>((resolve) => {
  const timer = setTimeout(resolve, PAINT_LIMIT_MS);
  requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); resolve(); }));
});
