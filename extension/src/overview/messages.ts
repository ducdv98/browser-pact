import type { BrowserIdentity, JsonObject } from '../../../shared/protocol.ts';
import type { CardAction, OverviewSpace } from './cards.ts';

export const OVERVIEW_PAGE = 'overview.html';
export const OVERVIEW_PORT = 'overview';

export type SavedSpaceSummary = { spaceId: number; name: string; tabCount: number };
export type ConnectedAgent = { agentKey: string; agentName: string };

export type OverviewUpdate =
  | { type: 'state'; spaces: OverviewSpace[]; savedSpaces: SavedSpaceSummary[]; brokerConnected: boolean;
      browser: BrowserIdentity; version: string; update?: JsonObject }
  | { type: 'preview'; spaceId: number; tabId: number; image: string };

export type OverviewRequest = { type: 'preview'; spaceId: number };

export type OverviewAction =
  | { action: 'create' }
  | { action: CardAction | 'stop' | 'close' | 'panel'; spaceId: number }
  | { action: 'rename'; spaceId: number; name: string };

export type OverviewRecoveryAction =
  | { action: 'restore' | 'forget'; spaceId: number }
  | { action: 'assign'; spaceId: number; agentKey: string };

export type OverviewActionResult = { ok: true } | { ok: false; error: string; code?: string };

export type OverviewSavedResult =
  | { ok: true; spaces: SavedSpaceSummary[]; agents: ConnectedAgent[] }
  | Extract<OverviewActionResult, { ok: false }>;

export type HandoffNoticeRequest =
  | { type: 'handoff-notice'; action: 'get' }
  | { type: 'handoff-notice'; action: 'set'; enabled: boolean };

export type HandoffNoticeResult = { ok: true; enabled: boolean } | { ok: false };

export function isOverviewSender(sender?: chrome.runtime.MessageSender) {
  return sender?.id === chrome.runtime.id && sender.frameId === 0 &&
    sender.url === chrome.runtime.getURL(OVERVIEW_PAGE);
}
