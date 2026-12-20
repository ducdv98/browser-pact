import { readSavedSpace, savedUrl } from './checkpoint-model.ts';

interface LiveWindow {
  id?: number;
  tabs?: readonly { id?: number; url?: string }[];
}

interface RecoveryInput {
  saved: readonly unknown[];
  liveWindows: readonly LiveWindow[];
  storedEpoch: string;
  currentEpoch: { epoch: string; canReconcile: boolean };
}

interface Decision {
  spaceId: number | undefined;
  action: 'adopt' | 'dormant' | 'drop';
}

export function decideRecovery({ saved, liveWindows, storedEpoch, currentEpoch }: RecoveryInput): Decision[] {
  const windows = new Map(liveWindows.map((window) => [window.id, window]));
  return saved.map((entry) => {
    const space = readSavedSpace(entry);
    if (!space) {
      const spaceId = entry && typeof entry === 'object' && 'id' in entry && typeof entry.id === 'number'
        ? entry.id : undefined;
      return { spaceId, action: 'drop' };
    }
    const spaceId = space.id;
    if (space.windowId === null || storedEpoch !== currentEpoch.epoch) return { spaceId, action: 'dormant' };
    const tabs = windows.get(space.windowId)?.tabs;
    if (currentEpoch.canReconcile) return { spaceId, action: tabs?.length ? 'adopt' : 'drop' };
    const liveUrls = new Map(tabs?.map((tab) => [tab.id, tab.url]));
    const matches = space.tabs.length > 0 && space.tabs.every(({ tabId, url }) => {
      const liveUrl = liveUrls.get(tabId);
      return liveUrl !== undefined && (url === 'about:blank' ? liveUrl === url : savedUrl(liveUrl) === url);
    });
    return { spaceId, action: matches ? 'adopt' : 'dormant' };
  });
}
