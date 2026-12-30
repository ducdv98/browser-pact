import { PANEL_PAGE } from '../panel/messages.ts';

export const debuggerAvailable = true;
export const panelOpensByClick = true;
export const gestureCommands: readonly string[] = [];
export const noticesAvailable = true;
/** Chrome acts on its command shortcuts before the page gets the key. */
export const cancelledKeysStopShortcuts = false;
/** The overlay hears that its port has closed, and removes itself. */
export const overlayOutlivesExtension = false;

/** Chrome keeps the Person's drag from the page before the overlay hears of it. */
export const refusedDragsNeedNoEffect = false;

/** The overlay of a frame of the same origin can call a function of the other's. */
export const reachesFrameOverlay = true;

/** Chrome's manifest declares the overlay. */
export async function registerOverlay() {}

export function getBrowserWindows() {
  return chrome.windows.getAll({ populate: true, windowTypes: ['normal', 'popup'] });
}

export function getLastFocusedNormalWindow(): Promise<chrome.windows.Window | undefined> {
  return chrome.windows.getLastFocused({ windowTypes: ['normal'] });
}

export function debuggerApi() {
  return chrome.debugger;
}

export function createPreviewCanvas(width: number, height: number) {
  return new OffscreenCanvas(width, height);
}

/** Chrome captures through the debugger. */
export function captureTab(_tabId: number, _options: object): Promise<string> {
  throw new Error('Chrome captures through the debugger.');
}

export async function openPanel(tabId: number) {
  // Queue both calls inside the user gesture that requested the panel.
  await Promise.all([
    chrome.sidePanel.setOptions({ tabId, path: PANEL_PAGE, enabled: true }),
    chrome.sidePanel.open({ tabId }),
  ]);
}

/** A shortcut is a gesture that opens a panel like any other. */
export function openPanelByShortcut(tabId: number) {
  return openPanel(tabId);
}

export function openOrClosedShadowRoot(element: HTMLElement) {
  return chrome.dom.openOrClosedShadowRoot(element);
}

export async function openCheckpointStorage() {
  await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
  return chrome.storage.local;
}

/** A closed window is saved at once. */
export const windowCloseSettleMs = 0;

/** Chrome says itself when it has started, and keeps no window from the run before. */
export async function markRunWindow(_windowId: number, _run: string) {}

export async function isRunWindow(_windowId: number, _run: string) {
  return true;
}

export function pendingTabUrl(tab: Pick<chrome.tabs.Tab, 'pendingUrl'>) {
  return tab.pendingUrl;
}

/** Whether a tab opened at `url` shows its first page. Until then Chrome gives it no address, only a pending one. */
export function firstPageCommitted(tab: Pick<chrome.tabs.Tab, 'url' | 'pendingUrl'>, _url: string) {
  return !!tab.url && !tab.pendingUrl;
}

export function finalDownloadUrl(item: Pick<chrome.downloads.DownloadItem, 'finalUrl'>) {
  return item.finalUrl;
}

export function isOwnExtensionSender(sender: chrome.runtime.MessageSender) {
  if (sender.id !== chrome.runtime.id || !sender.url || !URL.canParse(sender.url)) return false;
  const url = new URL(sender.url);
  return url.protocol === 'chrome-extension:' && url.host === chrome.runtime.id
    && (sender.origin === undefined || sender.origin === `chrome-extension://${chrome.runtime.id}`);
}

export function isForeignExtensionFrame(src: string) {
  const id = /^chrome-extension:\/\/([a-p]{32})(?=[/?#]|$)/i.exec(src)?.[1];
  return !!id && id.toLowerCase() !== chrome.runtime.id;
}
