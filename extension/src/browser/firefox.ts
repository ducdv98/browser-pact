import { ProtocolFailure } from '../../../shared/protocol-error.ts';

export const debuggerAvailable = false;
/** Firefox opens a sidebar only for its own button or a shortcut, so no button of a page can. */
export const panelOpensByClick = false;
/** Commands whose key Firefox itself must get, because only that opens the side panel. */
export const gestureCommands: readonly string[] = ['open-panel'];
/** The build asks for no permission to show notifications. */
export const noticesAvailable = false;
/** A page key that the overlay cancels does not reach Firefox's own command shortcuts. */
export const cancelledKeysStopShortcuts = true;
/**
 * Firefox stops the content scripts of an extension that is removed or reloaded without telling them, and leaves what
 * they put in the page. So what the overlay shows must depend on a style sheet that Firefox takes away with them.
 */
export const overlayOutlivesExtension = true;

/**
 * A drag of the Person from outside the page reaches the page's listeners. To cancel its `dragover` would accept it, so
 * the overlay also answers that nothing is taken there.
 */
export const refusedDragsNeedNoEffect = true;

/** A content script sees nothing that the script of another frame has put on its window, also of the same origin. */
export const reachesFrameOverlay = false;

/**
 * Puts the overlay, with the Shield and the Dock, in every page and frame, those that are open already too. It fails
 * unless it could, and the extension takes no Agent request before it has.
 */
export async function registerOverlay() {
  const scripts = [{
    id: 'overlay', js: ['overlay.js'], css: ['overlay.css'], cssOrigin: 'USER' as const, matches: ['<all_urls>'],
    runAt: 'document_start' as const, allFrames: true, matchOriginAsFallback: true,
  }];
  const registered = await chrome.scripting.getRegisteredContentScripts({ ids: ['overlay'] });
  if (registered.length) await chrome.scripting.updateContentScripts(scripts);
  else await chrome.scripting.registerContentScripts(scripts);
  const tabs = await chrome.tabs.query({});
  // Firefox injects nothing into the pages that are open already.
  await Promise.all(tabs.map(async ({ id, url, discarded }) => {
    if (id === undefined || discarded || !/^(https?|file):/.test(url ?? '')) return;
    try {
      const frames = await chrome.scripting.executeScript({
        target: { tabId: id, allFrames: true }, func: () => 'browserPactOverlay' in globalThis, injectImmediately: true,
      });
      const frameIds = frames.flatMap(({ frameId, result }) => result === false ? [frameId] : []);
      if (!frameIds.length) return;
      const target = { tabId: id, frameIds };
      await chrome.scripting.insertCSS({ target, files: ['overlay.css'], origin: 'USER' });
      await chrome.scripting.executeScript({ target, files: ['overlay.js'], injectImmediately: true });
    } catch (error) {
      // Firefox keeps every extension out of some sites of its own.
      if (!/Missing host permission/.test(String(error))) throw error;
    }
  }));
}

// Firefox 162 reports the windowTypes query option as an extension error.
export async function getBrowserWindows() {
  return (await chrome.windows.getAll({ populate: true })).filter(({ type }) => type === 'normal' || type === 'popup');
}

export async function getLastFocusedNormalWindow() {
  const window = await chrome.windows.getLastFocused();
  if (window.type === 'normal') return window;
}

export function debuggerApi(): never {
  throw new ProtocolFailure({ code: 'UNSUPPORTED', message: 'The debugger is unavailable in Firefox.' });
}

/** Firefox needs no canvas for a preview: it captures the tab at the preview's size. */
export function createPreviewCanvas(_width: number, _height: number): never {
  throw new ProtocolFailure({ code: 'UNSUPPORTED', message: 'Previews are unavailable in Firefox.' });
}

export interface CaptureOptions {
  format: 'png' | 'jpeg';
  quality?: number;
  /** Image pixels for each CSS pixel. */
  scale: number;
  /** In CSS pixels of the page, also outside the view. Without it, the view. */
  rect?: { x: number; y: number; width: number; height: number };
}

/** A data URL of what the tab shows, also when another tab or window is in front of it. */
export function captureTab(tabId: number, options: CaptureOptions): Promise<string> {
  return (chrome.tabs as unknown as { captureTab(id: number, options: CaptureOptions): Promise<string> }).captureTab(tabId, options);
}

export async function openPanel(_tabId: number): Promise<void> {
  throw new ProtocolFailure({ code: 'UNSUPPORTED', message: 'The Space panel is unavailable in Firefox.' });
}

/** Opens the sidebar of the window in front. It works only while the Person's own shortcut is being handled. */
export function openPanelByShortcut(_tabId: number): Promise<void> {
  return (chrome as unknown as { sidebarAction: { open(): Promise<void> } }).sidebarAction.open();
}

export function openOrClosedShadowRoot(element: HTMLElement) {
  return (element as HTMLElement & { openOrClosedShadowRoot?: ShadowRoot | null }).openOrClosedShadowRoot ?? null;
}

const requested = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

/**
 * The extension's own IndexedDB outlasts Firefox. Pages and content scripts cannot reach it, unlike storage.local,
 * which Firefox cannot close to content scripts.
 */
async function openKeptStorage() {
  const opening = indexedDB.open('browser-pact', 1);
  opening.onupgradeneeded = () => opening.result.createObjectStore('kept');
  const database = await requested(opening);
  return {
    get: (key: string) => requested(database.transaction('kept').objectStore('kept').get(key)),
    set(items: Record<string, unknown>) {
      const transaction = database.transaction('kept', 'readwrite');
      for (const [key, value] of Object.entries(items)) transaction.objectStore('kept').put(value, key);
      return new Promise<void>((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(transaction.error);
      });
    },
  };
}

export async function openCheckpointStorage() {
  // This storage area is available to extension pages and the background, including after the event page wakes. Firefox
  // clears it on an extension reload and on its own restart, after which the kept copy is read.
  const session = chrome.storage.session;
  if (!session) throw new Error('Space checkpoint storage is unavailable in Firefox.');
  if (!globalThis.indexedDB) {
    console.error('Firefox has no IndexedDB for this extension. Saved Spaces are not kept across a restart of Firefox.');
    return session;
  }
  const kept = await openKeptStorage();
  return {
    async get(key: string) {
      const current = await session.get(key);
      return key in current ? current : { [key]: await kept.get(key) };
    },
    async set(items: Record<string, unknown>) {
      await kept.set(items);
      await session.set(items);
    },
  } as Pick<chrome.storage.StorageArea, 'get' | 'set'>;
}

/**
 * A quit closes the windows one by one, and tells the extension of each as if the Person had closed it. So what a closed
 * window changes is saved only once Firefox has had time to be gone.
 */
export const windowCloseSettleMs = 2_000;

const RUN_MARK = 'browser-pact-run';
type WindowValues = {
  setWindowValue(windowId: number, key: string, value: string): Promise<void>;
  getWindowValue(windowId: number, key: string): Promise<unknown>;
};
const windowValues = () => (chrome as unknown as { sessions: WindowValues }).sessions;

/**
 * Firefox tells no extension that it has restarted when the extension was installed only then, and it numbers windows
 * and tabs from the start again. A value on a window outlasts an extension reload, and no new window has it.
 */
export function markRunWindow(windowId: number, run: string) {
  return windowValues().setWindowValue(windowId, RUN_MARK, run);
}

export async function isRunWindow(windowId: number, run: string) {
  return await windowValues().getWindowValue(windowId, RUN_MARK).catch(() => undefined) === run;
}

export function pendingTabUrl(_tab: Pick<chrome.tabs.Tab, 'pendingUrl'>): undefined {
  return undefined;
}

/**
 * Whether a tab opened at `url` has its first page, or will get none. While it loads, Firefox gives its address as
 * `about:blank`; a load that ends there brought no page, as of an empty reply or a download.
 */
export function firstPageCommitted(tab: Pick<chrome.tabs.Tab, 'url' | 'status'>, url: string) {
  return !!tab.url && (tab.url !== 'about:blank' || tab.status === 'complete' || url === 'about:blank');
}

export function finalDownloadUrl(_item: Pick<chrome.downloads.DownloadItem, 'finalUrl'>): undefined {
  return undefined;
}

export function isOwnExtensionSender(sender: chrome.runtime.MessageSender) {
  if (sender.id !== chrome.runtime.id || !sender.url) return false;
  const url = URL.parse(sender.url);
  const expected = new URL(chrome.runtime.getURL(''));
  return url?.protocol === expected.protocol && url.host === expected.host
    && (sender.origin === undefined || sender.origin === `${expected.protocol}//${expected.host}`);
}

export function isForeignExtensionFrame(src: string) {
  const url = URL.parse(src);
  return url?.protocol === 'moz-extension:' && url.host !== new URL(chrome.runtime.getURL('')).host;
}
