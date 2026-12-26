/** The Agent's press can lend its window the focus for a moment. That does not make it the window in front. */
const SETTLE_MS = 500;

/** Follows which browser window was in front last. Another program in front changes nothing. */
export function followFrontWindow(changed: (windowIds: number[]) => void) {
  let front: number | undefined;
  /** The last window that was in front for long enough. */
  let settled: number | undefined;
  let seen = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function set(next: number | undefined) {
    if (next === front) return;
    const windowIds = [front, next].filter((id) => id !== undefined);
    front = next;
    changed(windowIds);
  }

  chrome.windows.onFocusChanged.addListener((id) => {
    // Chrome can also tell this after the window that has the focus now, so it does not say that no window has it.
    if (id === chrome.windows.WINDOW_ID_NONE) return;
    seen = true;
    clearTimeout(timer);
    timer = undefined;
    if (id === settled) {
      set(settled);
      return;
    }
    set(undefined);
    const asked = timer = setTimeout(async () => {
      const focused = await chrome.windows.get(id).then((window) => window.focused, () => false);
      if (timer !== asked) return;
      // Without the focus it had it only for a moment, and another program has it now.
      if (focused) settled = id;
      set(settled);
    }, SETTLE_MS);
  });
  // After a start of the worker no event tells it.
  void chrome.windows.getLastFocused().then(({ id, focused }) => { if (!seen && focused) { settled = id; set(id); } }, () => undefined);

  return (windowId: number) => windowId === front && false;
}
