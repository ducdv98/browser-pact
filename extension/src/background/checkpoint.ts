import { maskUrl } from '../../../shared/credential-mask.ts';
import { initialControl } from '../../../shared/control.ts';
import type { SpaceSummary, TabSummary } from '../../../shared/protocol.ts';
import type { SpaceRegistry } from './spaces.ts';

interface SavedTab {
  tabId: number;
  openedBy: TabSummary['openedBy'];
  managed: boolean;
  url: string;
  active: boolean;
}

interface SavedSpace {
  id: number;
  name: string;
  windowId: number;
  createdBy: SpaceSummary['createdBy'];
  createdAt: number;
  personHeld?: boolean;
  reclaim?: { agentKey: string; proof: string };
  tabs: SavedTab[];
}

function savedUrl(url?: string) {
  return url && /^https?:\/\//i.test(url) ? maskUrl(url) : 'about:blank';
}

function validTab(tab: SavedTab) {
  return tab && Number.isSafeInteger(tab.tabId) && typeof tab.managed === 'boolean'
    && (tab.openedBy === 'agent' || tab.openedBy === 'user');
}

export class Checkpoint {
  private epoch?: string;
  private ready = false;
  private dirty = false;
  private writing = false;

  private readonly registry: SpaceRegistry;

  constructor(registry: SpaceRegistry) {
    this.registry = registry;
  }

  async recover() {
    try {
      await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
      const [{ spaceEpoch }, { spaceCheckpoint: checkpoint }] = await Promise.all([
        chrome.storage.session.get('spaceEpoch'), chrome.storage.local.get('spaceCheckpoint'),
      ]);
      this.epoch = typeof spaceEpoch === 'string' ? spaceEpoch : crypto.randomUUID();
      if (spaceEpoch !== this.epoch) await chrome.storage.session.set({ spaceEpoch: this.epoch });
      const spaceCheckpoint = checkpoint as { version?: unknown; epoch?: unknown; nextSpaceId?: unknown; spaces?: unknown } | undefined;
      if (spaceCheckpoint?.version !== 1) return;
      this.registry.restoreCounter(spaceCheckpoint.nextSpaceId);
      if (spaceCheckpoint.epoch !== this.epoch || !Array.isArray(spaceCheckpoint.spaces)) return;
      const targets = await chrome.debugger.getTargets().catch(() => []);
      for (const saved of spaceCheckpoint.spaces as SavedSpace[]) {
        if (!saved || !Number.isSafeInteger(saved.id) || !Number.isSafeInteger(saved.windowId)
          || typeof saved.name !== 'string' || !Number.isFinite(saved.createdAt) || !Array.isArray(saved.tabs)) continue;
        const live = await chrome.windows.get(saved.windowId, { populate: true }).catch(() => undefined);
        if (!live?.tabs?.length) continue;
        const known = new Map(saved.tabs.filter(validTab).map((tab) => [tab.tabId, tab]));
        const summary: SpaceSummary = {
          ...initialControl(), spaceId: saved.id, name: saved.name, windowId: saved.windowId,
          groupId: null, createdBy: saved.createdBy === 'user' ? 'user' : 'agent', createdAt: saved.createdAt,
          ownerName: null, userReason: 'released', error: null, statusText: '', tabs: [], isolation: 'shared-profile',
        };
        const space = this.registry.register(summary, saved.windowId);
        space.recovered = true;
        space.personHeld = saved.personHeld === true;
        if (!space.personHeld && typeof saved.reclaim?.agentKey === 'string' && typeof saved.reclaim.proof === 'string') {
          space.reclaim = saved.reclaim;
        }
        for (const tab of live.tabs) {
          if (tab.id === undefined) continue;
          const prior = known.get(tab.id);
          this.registry.registerTab(space, tab, prior?.openedBy ?? 'user', prior?.managed ?? false);
          if (prior?.managed && targets.some((target) => target.tabId === tab.id && target.attached)) {
            await chrome.debugger.detach({ tabId: tab.id }).catch(() => undefined);
          }
        }
      }
    } finally {
      this.registry.finishRecovery();
      this.ready = true;
      if (this.dirty) this.changed();
    }
  }

  changed() {
    this.dirty = true;
    if (!this.ready || !this.epoch || this.writing) return;
    this.writing = true;
    queueMicrotask(() => void this.save());
  }

  private async save() {
    this.dirty = false;
    const { nextSpaceId, spaces } = this.registry.checkpointState();
    const saved = Array.from(spaces, (space): SavedSpace => {
      const { summary, ownerProof, reclaim, windowId } = space;
      const personHeld = space.personHeld || summary.userReason === 'takeover'
        || summary.control === 'AGENT_PAUSED' || summary.control === 'STOPPED';
      const retain = summary.control === 'AGENT_CONTROL' || summary.userReason === 'handoff';
      return {
        id: summary.spaceId, name: summary.name, windowId, createdAt: summary.createdAt, createdBy: summary.createdBy,
        personHeld,
        reclaim: personHeld ? undefined
          : retain && summary.owner && ownerProof ? { agentKey: summary.owner, proof: ownerProof } : reclaim,
        tabs: [...space.tabs.values()].map(({ tabId, openedBy, managed, info }) => ({
          tabId, openedBy, managed, url: savedUrl(info.url), active: info.active,
        })),
      };
    });
    await chrome.storage.local.set({ spaceCheckpoint: { version: 1, epoch: this.epoch, nextSpaceId, spaces: saved } })
      .catch(() => undefined);
    this.writing = false;
    if (this.dirty) this.changed();
  }
}
