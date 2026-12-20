import type { DockAction, DockPosition, DockState } from './dock.ts';

export const OVERLAY_PORT = 'overlay';
export const HEARTBEAT_MS = 2_000;

export type OverlayRequest =
  | { type: 'heartbeat' }
  | { type: 'foreign-frame-removed' }
  | { type: 'action'; action: DockAction }
  | { type: 'position'; position: DockPosition };

export type OverlayUpdate =
  | { type: 'state'; state: DockState | null }
  | { type: 'position'; position: DockPosition };
