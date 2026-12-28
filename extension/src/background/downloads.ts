import { debuggerAvailable, finalDownloadUrl } from '#extension-platform';
import type { SpaceRegistry, SpaceTab } from './spaces.ts';

interface Entry { id: number; spaceId: number; startedAt: number }
interface Pending { spaceId: number; url: string; at: number }

/** Downloads a Space's pages started, matched to Chrome's download items by URL and time. */
export class Downloads {
  private readonly registry: SpaceRegistry;
  private readonly entries: Entry[] = [];
  private readonly pending: Pending[] = [];

  constructor(registry: SpaceRegistry) {
    this.registry = registry;
    if (!debuggerAvailable) return;
    chrome.downloads.onCreated.addListener((item) => {
      const now = Date.now();
      const index = this.pending.findIndex((entry) => now - entry.at < 10_000 && (entry.url === item.url || entry.url === finalDownloadUrl(item)));
      if (index < 0) return;
      const [match] = this.pending.splice(index, 1);
      this.entries.push({ id: item.id, spaceId: match.spaceId, startedAt: now });
    });
  }

  /** Called when a page of a Space announces a download. */
  begin(tab: SpaceTab, params: { url?: string }) {
    const now = Date.now();
    while (this.pending.length && now - this.pending[0].at > 10_000) this.pending.shift();
    this.pending.push({ spaceId: tab.space.summary.spaceId, url: String(params.url ?? ''), at: now });
  }

  async list(spaceId: number) {
    const mine = this.entries.filter((entry) => entry.spaceId === spaceId);
    const items = await Promise.all(mine.map(async (entry) => {
      const [item] = await chrome.downloads.search({ id: entry.id });
      return item && {
        id: item.id, filename: item.filename, url: finalDownloadUrl(item) || item.url, state: item.state,
        bytes: item.fileSize > 0 ? item.fileSize : item.bytesReceived, startedAt: entry.startedAt, mime: item.mime,
      };
    }));
    return { downloads: items.filter((item) => item !== undefined) };
  }
}
