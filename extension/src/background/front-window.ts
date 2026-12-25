/** The Agent's press can lend its window the focus for a moment. That does not make it the window in front. */
const SETTLE_MS = 500;

/** Follows which browser window was in front last. Another program in front changes nothing. */
export function followFrontWindow(changed: (windowIds: number[]) => void) {
  let front: number | undefined;
  let seen = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function set(next: number | undefined) {
    if (next === front) return;
    const windowIds = [front, next].filter((id) => id !== undefined);
    front = next;
    changed(windowIds);
  }

  chrome.windows.onFocusChanged.addListener((id) => {
    if (id === chrome.windows.WINDOW_ID_NONE) return;
    seen = true;
    clearTimeout(timer);
    if (id === front) return;
    set(undefined);
    timer = setTimeout(() => set(id), SETTLE_MS);
  });
  // After a start of the worker no event tells it.
  void chrome.windows.getLastFocused().then(({ id, focused }) => { if (!seen && focused) set(id); }, () => undefined);

  return (windowId: number) => windowId === front;
}
