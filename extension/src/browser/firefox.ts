import { ProtocolFailure } from '../../../shared/protocol-error.ts';

export const spaceFeaturesUnavailable = 'Spaces, Agent controls, captures and recovery are unavailable in Firefox.';
export const debuggerAvailable = false;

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

export function createPreviewCanvas(_width: number, _height: number): never {
  throw new ProtocolFailure({ code: 'UNSUPPORTED', message: 'Previews are unavailable in Firefox.' });
}

export async function openPanel(_tabId: number): Promise<void> {
  throw new ProtocolFailure({ code: 'UNSUPPORTED', message: 'The Space panel is unavailable in Firefox.' });
}

export function openOrClosedShadowRoot(element: HTMLElement) {
  return (element as HTMLElement & { openOrClosedShadowRoot?: ShadowRoot | null }).openOrClosedShadowRoot ?? null;
}

export async function openCheckpointStorage() {
  // This storage area is available to extension pages and the background, including after the event page wakes.
  const session = chrome.storage.session;
  if (!session) throw new Error('Space checkpoint storage is unavailable in Firefox.');
  return session;
}

export function pendingTabUrl(_tab: Pick<chrome.tabs.Tab, 'pendingUrl'>): undefined {
  return undefined;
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
