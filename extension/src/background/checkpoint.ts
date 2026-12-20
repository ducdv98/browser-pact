import { reclaimForSave } from '../../../shared/reclaim.ts';
import { readCheckpoint, serializeCheckpoint } from './checkpoint-model.ts';
import type { SavedSpace } from './checkpoint-model.ts';
import { DebuggerSessions } from './debugger-sessions.ts';
import { decideRecovery } from './recovery.ts';
import type { SpaceRegistry } from './spaces.ts';

export class Checkpoint {
  private epoch?: string;
  private ready = false;
  private dirty = false;
  private writing?: Promise<void>;

  private readonly registry: SpaceRegistry;

  constructor(registry: SpaceRegistry) {
    this.registry = registry;
  }

  async recover(isBrowserStartup = () => false) {
    try {
      await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
      const [{ spaceEpoch }, { spaceCheckpoint }] = await Promise.all([
        chrome.storage.session.get('spaceEpoch'), chrome.storage.local.get('spaceCheckpoint'),
      ]);
      const checkpoint = readCheckpoint(spaceCheckpoint);
      const canReconcile = typeof spaceEpoch === 'string' && !!spaceEpoch;
      // Session storage is also cleared on extension reload. Only a reload may
      // validate old ids against the current windows without a session epoch.
      this.epoch = canReconcile ? spaceEpoch : crypto.randomUUID();
      if (!canReconcile) await chrome.storage.session.set({ spaceEpoch: this.epoch });
      if (!checkpoint) return;
      this.registry.restoreCounter(checkpoint.nextSpaceId);
      const liveWindows = new Map<number, chrome.windows.Window>();
      if (!isBrowserStartup() && (!canReconcile || checkpoint.epoch === this.epoch)) {
        await Promise.all(checkpoint.spaces.map(async ({ windowId }) => {
          if (windowId === null) return;
          const live = await chrome.windows.get(windowId, { populate: true }).catch(() => undefined);
          if (live) liveWindows.set(windowId, { ...live, id: windowId });
        }));
      }
      const decisions = decideRecovery({
        saved: checkpoint.spaces, liveWindows: [...liveWindows.values()], storedEpoch: checkpoint.epoch,
        currentEpoch: { epoch: !canReconcile && !isBrowserStartup() ? checkpoint.epoch : this.epoch, canReconcile },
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
    } finally {
      try {
        await DebuggerSessions.detachStale().catch(() => undefined);
        await this.registry.finishRecovery();
      } finally {
        this.ready = true;
        await this.flush();
      }
    }
  }

  changed() {
    this.dirty = true;
    void this.flush();
  }

  flush() {
    if (!this.ready || !this.epoch || !this.dirty) return this.writing;
    this.writing ??= Promise.resolve().then(async () => {
      try {
        while (this.dirty) {
          this.dirty = false;
          await this.save();
        }
      } finally {
        this.writing = undefined;
      }
    });
    return this.writing;
  }

  private async save() {
    const { nextSpaceId, spaces, dormant } = this.registry.checkpointState();
    const saved = Array.from(spaces, (space): SavedSpace => {
      const { summary, ownerProof, reclaim, windowId } = space;
      return {
        id: summary.spaceId, name: summary.name, windowId, createdAt: summary.createdAt, createdBy: summary.createdBy,
        reclaim: reclaimForSave({ ...summary, ownerProof, reclaim }),
        tabs: [...space.tabs.values()].sort((a, b) => a.info.index - b.info.index)
          .map(({ tabId, openedBy, managed, info }) => ({ tabId, openedBy, managed, url: info.pendingUrl ?? info.url ?? 'about:blank', active: info.active })),
      };
    });
    const model = serializeCheckpoint({ version: 1, epoch: this.epoch, nextSpaceId, spaces: [...saved, ...dormant] });
    await chrome.storage.local.set({ spaceCheckpoint: model }).catch(() => undefined);
  }
}
