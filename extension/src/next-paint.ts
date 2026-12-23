/** Longest wait for a frame. Chrome draws a covered window rarely, or not at all. */
const PAINT_LIMIT_MS = 500;

/** Resolves to true once the page has painted, or to false after the limit when Chrome is not drawing it. */
export const nextPaint = () => new Promise<boolean>((resolve) => {
  const timer = setTimeout(resolve, PAINT_LIMIT_MS, false);
  requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); resolve(true); }));
});
