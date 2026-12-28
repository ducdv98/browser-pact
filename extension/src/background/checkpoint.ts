import { openCheckpointStorage, pendingTabUrl } from '#extension-platform';
import { reclaimForSave } from '../../../shared/reclaim.ts';
import { readCheckpoint, serializeCheckpoint } from './checkpoint-model.ts';
import type { SavedSpace } from './checkpoint-model.ts';
import { DebuggerSessions } from './debugger-sessions.ts';
import { failure } from './failure.ts';
import { decideRecovery } from './recovery.ts';
import type { SpaceRegistry } from './spaces.ts';

export class Checkpoint {
  private storage?: Awaited<ReturnType<typeof openCheckpointStorage>>;
  private epoch?: string;
  private ready = false;
  private dirty = false;
  private writing?: Promise<void>;

  private readonly registry: SpaceRegistry;

  constructor(registry: SpaceRegistry) {
    this.registry = registry;
  }

  async recover(isBrowserStartup = () => false) {
    let publishReloadEpoch = false;
    try {
      const storage = this.storage = await openCheckpointStorage();
      const [{ spaceEpoch }, { spaceCheckpoint }] = await Promise.all([
        chrome.storage.session.get('spaceEpoch'), storage.get('spaceCheckpoint'),
      ]);
      const checkpoint = readCheckpoint(spaceCheckpoint);
      const browserStartup = isBrowserStartup();
      const canReconcile = !browserStartup && typeof spaceEpoch === 'string' && !!spaceEpoch;
      // Keep using match-based recovery across interrupted reloads until the
      // reconciled checkpoint is durable and its epoch can be published.
      const reloadEpoch = !canReconcile && !browserStartup ? checkpoint?.epoch : undefined;
      this.epoch = canReconcile ? spaceEpoch : reloadEpoch ?? crypto.randomUUID();
      if (!canReconcile && !reloadEpoch) await chrome.storage.session.set({ spaceEpoch: this.epoch });
      if (!checkpoint) return;
      this.registry.restoreCounter(checkpoint.nextSpaceId);
      const liveWindows = new Map<number, chrome.windows.Window>();
      if (!browserStartup && checkpoint.epoch === this.epoch) {
        await Promise.all(checkpoint.spaces.map(async ({ windowId }) => {
          if (windowId === null) return;
          const live = await chrome.windows.get(windowId, { populate: true }).catch(() => undefined);
          if (live) liveWindows.set(windowId, { ...live, id: windowId });
        }));
      }
      const decisions = decideRecovery({
        saved: checkpoint.spaces, liveWindows: [...liveWindows.values()], storedEpoch: checkpoint.epoch,
        currentEpoch: { epoch: this.epoch, canReconcile },
      });
      const now = Date.now();
      for (const [index, saved] of checkpoint.spaces.entries()) {
        this.registry.restoreCounter(saved.id);
        const { action } = decisions[index];
        if (action === 'dormant') this.registry.saveDormant(saved, now);
        if (action !== 'adopt' || saved.windowId === null) continue;
        const live = liveWindows.get(saved.windowId)?.tabs ?? [];
        const known = new Map(saved.tabs.map((tab) => [tab.tabId, tab]));
        this.registry.adoptSaved(saved, saved.windowId, live, known);
      }
      this.registry.expireSaved(now);
      this.changed();
      publishReloadEpoch = reloadEpoch !== undefined;
    } finally {
      try {
        await DebuggerSessions.detachStale().catch(() => undefined);
        await this.registry.finishRecovery();
      } finally {
        this.ready = true;
        await this.flush();
        if (publishReloadEpoch) await chrome.storage.session.set({ spaceEpoch: this.epoch });
      }
    }
  }

  changed() {
    this.dirty = true;
    if (this.ready && !this.writing) void this.flush().catch((error) => console.warn('Space checkpoint write failed', error));
  }

  /** Writes the current Spaces now, even when nothing changed since the last write. */
  async saveNow() {
    this.dirty = true;
    await this.flush();
  }

  async flush() {
    if (!this.dirty) return this.writing;
    const storage = this.storage;
    if (!this.ready || !this.epoch || !storage) throw failure('INTERNAL', 'The Space checkpoint is unavailable.');
    this.writing ??= Promise.resolve().then(async () => {
      try {
        while (this.dirty) {
          this.dirty = false;
          await this.save(storage);
        }
      } catch {
        this.dirty = true;
        throw failure('INTERNAL', 'Could not save the Space checkpoint.');
      } finally {
        this.writing = undefined;
      }
    });
    return this.writing;
  }

  private async save(storage: chrome.storage.StorageArea) {
    const { nextSpaceId, spaces, dormant } = this.registry.checkpointState();
    const saved = Array.from(spaces, (space): SavedSpace => {
      const { summary, ownerProof, reclaim, windowId } = space;
      return {
        id: summary.spaceId, name: summary.name, windowId, createdAt: summary.createdAt, createdBy: summary.createdBy,
        reclaim: reclaimForSave({ ...summary, ownerProof, reclaim }),
        tabs: [...space.tabs.values()].sort((a, b) => a.info.index - b.info.index)
          .map(({ tabId, openedBy, managed, info }) => ({ tabId, openedBy, managed, url: pendingTabUrl(info) ?? info.url ?? 'about:blank', active: info.active })),
      };
    });
    const model = serializeCheckpoint({ version: 1, epoch: this.epoch, nextSpaceId, spaces: [...saved, ...dormant] });
    await storage.set({ spaceCheckpoint: model });
  }
}
