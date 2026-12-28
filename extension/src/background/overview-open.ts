import { getBrowserWindows, getLastFocusedNormalWindow, pendingTabUrl } from '#extension-platform';
import { OVERVIEW_PAGE } from '../overview/messages.ts';
import type { SpaceRegistry } from './spaces.ts';

const focusHistoryKey = 'overviewWindowFocusHistory';

export function registerOverviewOpen(registry: Pick<SpaceRegistry, 'isSpaceWindow'>, recovered: Promise<unknown>,
    waitForRestoreWindowIds?: () => Promise<void>) {
  const url = chrome.runtime.getURL(OVERVIEW_PAGE);
  const focusHistory = new Set<number>();
  const historyLoaded = chrome.storage.session.get(focusHistoryKey).then((stored) => {
    const previous: unknown = stored[focusHistoryKey];
    if (Array.isArray(previous)) {
      const current = [...focusHistory];
      focusHistory.clear();
      for (const id of previous) if (Number.isSafeInteger(id)) focusHistory.add(id);
      for (const id of current) remember(id);
    }
  }).catch(() => undefined);

  function remember(id: number) {
    focusHistory.delete(id);
    focusHistory.add(id);
  }

  function saveHistory() {
    void chrome.storage.session.set({ [focusHistoryKey]: [...focusHistory] }).catch(() => undefined);
  }

  chrome.windows.onFocusChanged.addListener((id) => {
    if (id === chrome.windows.WINDOW_ID_NONE) return;
    void historyLoaded.then(() => {
      remember(id);
      saveHistory();
    });
  });
  chrome.windows.onRemoved.addListener((id) => {
    void historyLoaded.then(() => {
      if (focusHistory.delete(id)) saveHistory();
    });
  });

  function focus(window: chrome.windows.Window & { id: number }) {
    const options: chrome.windows.UpdateInfo = { focused: true };
    if (window.state === 'minimized') options.state = 'normal';
    return chrome.windows.update(window.id, options);
  }

  async function open() {
    await Promise.all([recovered, historyLoaded]);
    const windows = await getBrowserWindows();
    await waitForRestoreWindowIds?.();
    const ordinary = windows.filter((window): window is chrome.windows.Window & { id: number } =>
      window.id !== undefined && !registry.isSpaceWindow(window.id));
    const lastFocused = await getLastFocusedNormalWindow().catch(() => undefined);
    const focusOrder = [...focusHistory];
    const recency = (window: chrome.windows.Window & { id: number }) => focusOrder.lastIndexOf(window.id);
    const lastAccess = (window: chrome.windows.Window) => Math.max(0, ...(window.tabs ?? []).map((tab) => tab.lastAccessed ?? 0));
    ordinary.sort((a, b) => Number(b.focused) - Number(a.focused)
      || Number(b.id === lastFocused?.id) - Number(a.id === lastFocused?.id)
      || recency(b) - recency(a) || lastAccess(b) - lastAccess(a));

    for (const window of ordinary) {
      if (registry.isSpaceWindow(window.id)) continue;
      const overview = window.tabs?.find((tab) => tab.url === url || pendingTabUrl(tab) === url);
      if (overview?.id === undefined) continue;
      try {
        await chrome.tabs.update(overview.id, { active: true });
        await focus(window);
        return;
      } catch {
        // A window or its Overview tab may have closed while the browser was focusing it.
      }
    }
    for (const window of ordinary) {
      if (window.type !== 'normal' || registry.isSpaceWindow(window.id)) continue;
      const tab = await chrome.tabs.create({ url, windowId: window.id, active: true }).catch(() => undefined);
      if (!tab) continue;
      await focus(window).catch(() => undefined);
      return;
    }
    await chrome.windows.create({ url, type: 'normal', focused: true });
  }

  let opening: Promise<void> | undefined;
  const openOverview = () => {
    opening ??= open().catch(() => undefined).finally(() => { opening = undefined; });
  };
  chrome.action.onClicked.addListener(openOverview);
  chrome.commands.onCommand.addListener((command) => {
    if (command === 'open-overview') openOverview();
  });
  return openOverview;
}
