import type { SavedSpace, SavedTab } from './checkpoint-model.ts';
import { failure } from './failure.ts';

const lifetimeMs = 7 * 24 * 60 * 60 * 1_000;
export const savedSpaceExpiryAlarm = 'saved-space-expiry';

export function expireDormant<T extends Pick<SavedSpace, 'windowId' | 'dormantSince'>>(spaces: readonly T[], now: number) {
  return spaces.filter(({ windowId, dormantSince }) =>
    windowId !== null || dormantSince === undefined || now - dormantSince < lifetimeMs);
}

export async function openSavedWindow(saved: SavedSpace, focused: boolean) {
  const window = await chrome.windows.create({ url: 'about:blank', focused, type: 'normal' });
  const windowId = window?.id;
  if (windowId === undefined) throw failure('INTERNAL', 'Chrome did not return the restored Space window.');
  try {
    const firstId = window?.tabs?.[0]?.id;
    if (firstId === undefined) throw failure('INTERNAL', 'Chrome did not return the restored Space tab.');
    const known = new Map<number, SavedTab>();
    for (const [index, tab] of saved.tabs.entries()) {
      if (index === 0) {
        if (tab.url !== 'about:blank') await chrome.tabs.update(firstId, { url: tab.url }).catch(() => undefined);
        known.set(firstId, tab);
        continue;
      }
      const options = { windowId, index, active: false };
      const created = await chrome.tabs.create({ ...options, url: tab.url }).catch(() =>
        chrome.tabs.create({ ...options, url: 'about:blank' }));
      if (created.id !== undefined) known.set(created.id, tab);
    }
    const active = [...known].find(([, tab]) => tab.active)?.[0] ?? firstId;
    await chrome.tabs.update(active, { active: true });
    const tabs = await chrome.tabs.query({ windowId });
    return { windowId, tabs, known };
  } catch (error) {
    await chrome.windows.remove(windowId).catch(() => undefined);
    throw error;
  }
}
