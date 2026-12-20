import { maskUrl } from '../../../shared/credential-mask.ts';
import type { Reclaim } from '../../../shared/reclaim.ts';
import type { SpaceSummary, TabSummary } from '../../../shared/protocol.ts';

export interface SavedTab {
  tabId: number;
  openedBy: TabSummary['openedBy'];
  managed: boolean;
  url: string;
  active: boolean;
}

export interface SavedSpace {
  id: number;
  name: string;
  windowId: number | null;
  createdBy: SpaceSummary['createdBy'];
  createdAt: number;
  reclaim: Reclaim;
  tabs: SavedTab[];
  dormantSince?: number;
}

export interface SpaceCheckpoint {
  version: 1;
  epoch: string;
  nextSpaceId: number;
  spaces: SavedSpace[];
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function identifier(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function timestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function creator(value: unknown): value is SavedSpace['createdBy'] {
  return value === 'agent' || value === 'user';
}

function allowedUrl(url: unknown): url is string {
  return typeof url === 'string' && (url === 'about:blank' || (
    /^https?:\/\//i.test(url) && URL.canParse(url)
  ));
}

export function savedUrl(url: unknown) {
  return allowedUrl(url) ? maskUrl(url) : 'about:blank';
}

function readTab(value: unknown, saving: boolean): SavedTab | undefined {
  if (!record(value)) return;
  const { tabId, openedBy, managed, url, active } = value;
  if (!identifier(tabId) || !creator(openedBy) || typeof managed !== 'boolean' || typeof active !== 'boolean') return;
  if (!saving && !allowedUrl(url)) return;
  return { tabId, openedBy, managed, url: savedUrl(url), active };
}

export function readSavedSpace(value: unknown, saving = false): SavedSpace | undefined {
  if (!record(value)) return;
  const { id, name, windowId, createdBy, createdAt, dormantSince } = value;
  if (!identifier(id) || typeof name !== 'string' || !name.trim() || (windowId !== null && !identifier(windowId))
    || !creator(createdBy) || !timestamp(createdAt) || !Array.isArray(value.tabs)
    || (dormantSince !== undefined && !timestamp(dormantSince))) return;

  const reclaim = value.personHeld !== true && record(value.reclaim)
    && typeof value.reclaim.agentKey === 'string' && value.reclaim.agentKey
    && typeof value.reclaim.proof === 'string' && value.reclaim.proof
    ? { agentKey: value.reclaim.agentKey, proof: value.reclaim.proof }
    : { agentKey: null, proof: null };
  const tabs = new Map<number, SavedTab>();
  for (const entry of value.tabs) {
    const tab = readTab(entry, saving);
    if (tab && !tabs.has(tab.tabId)) tabs.set(tab.tabId, tab);
  }
  return {
    id, name, windowId, createdBy, createdAt, reclaim, tabs: [...tabs.values()],
    ...(windowId === null && dormantSince !== undefined ? { dormantSince } : {}),
  };
}

function checkpoint(value: unknown, saving: boolean): SpaceCheckpoint | null {
  if (!record(value) || value.version !== 1 || typeof value.epoch !== 'string' || !value.epoch
    || !identifier(value.nextSpaceId) || !Array.isArray(value.spaces)) return null;
  const spaces = new Map<number, SavedSpace>();
  const windows = new Set<number>();
  for (const entry of value.spaces) {
    const space = readSavedSpace(entry, saving);
    if (!space || spaces.has(space.id) || (space.windowId !== null && windows.has(space.windowId))) continue;
    spaces.set(space.id, space);
    if (space.windowId !== null) windows.add(space.windowId);
  }
  return { version: 1, epoch: value.epoch, nextSpaceId: value.nextSpaceId, spaces: [...spaces.values()] };
}

export function serializeCheckpoint(value: unknown) {
  return checkpoint(value, true);
}

export function readCheckpoint(value: unknown) {
  return checkpoint(value, false);
}
