import { debuggerAvailable, finalDownloadUrl } from '#extension-platform';
import { shieldActive } from '../../../shared/control.ts';
import type { FirefoxDownload } from '../../../shared/protocol.ts';
import type { SpaceRegistry, SpaceTab } from './spaces.ts';

interface Entry { id: number; spaceId: number; startedAt: number }
interface Pending { spaceId: number; url: string; at: number }
/** A download as Firefox's BiDi reports it, which names its tab, so nothing has to be matched. */
interface Reported { id: number; spaceId: number; startedAt: number; filename: string; url: string; state: string; bytes: number }

/** Downloads a Space's pages started, matched to Chrome's download items by URL and time. */
export class Downloads {
  private readonly registry: SpaceRegistry;
  private readonly entries: Entry[] = [];
  private readonly pending: Pending[] = [];
  private readonly reported = new Map<string, Reported>();
  private reportedCount = 0;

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

  /** What the Broker hears from Firefox. */
  report(message: FirefoxDownload) {
    if (message.state === 'in_progress') {
      const tab = this.registry.byTab(message.tabId);
      // Only of a tab that is in a Space now, and that the Agent drives.
      if (!tab || !shieldActive(tab.space.summary)) return;
      tab.downloadStartedAt = performance.now();
      const { download, url, filename, state } = message;
      this.reported.set(download, {
        id: ++this.reportedCount, spaceId: tab.space.summary.spaceId, startedAt: Date.now(), filename, url, state, bytes: 0,
      });
      return;
    }
    const entry = this.reported.get(message.download);
    if (!entry) return;
    // Without the absolute path of the file there is nothing that could be saved.
    const whole = message.filename?.startsWith('/');
    Object.assign(entry, {
      state: whole ? message.state : 'interrupted', filename: message.filename ?? entry.filename, bytes: message.bytes,
    });
  }

  async list(spaceId: number) {
    // Only Firefox reports downloads; then there are none of Chrome's to look up.
    const told = [...this.reported.values()].filter((entry) => entry.spaceId === spaceId);
    if (!debuggerAvailable || told.length) return { downloads: told.map(({ spaceId: _, ...download }) => download) };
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
