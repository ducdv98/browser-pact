import type { ElementPointer, PanelAction, PanelRecording, PanelReport } from '../../../shared/protocol.ts';

export const PANEL_PAGE = 'panel.html';
export const PANEL_PORT = 'space-panel';

export type PanelControl = 'take-over' | 'pause' | 'resume' | 'stop' | 'give-back';

export type NetworkRow = {
  id: number;
  url: string;
  method: string;
  resourceType: string;
  status?: number;
  failure?: string;
  ms?: number;
};

export type NetworkDetail = {
  id: number;
  requestHeaders: Record<string, string>;
  responseHeaders?: Record<string, string>;
  payload?: string;
  body?: string;
};

export type ConsoleRow = {
  time: number;
  level: string;
  kind: 'message' | 'exception' | 'browser';
  text: string;
};

export type PanelTraffic = {
  network: NetworkRow[];
  console: ConsoleRow[];
  detail?: NetworkDetail;
};

export type PanelState = {
  tabId: number;
  spaceName: string;
  address: string;
  status: string;
  statusTone?: 'warning' | 'error';
  actions: PanelControl[];
  giveBackDraft?: string;
  giveBackUnread: boolean;
  giveBackPointers?: Pick<ElementPointer, 'id' | 'description'>[];
  picking?: boolean;
  pickFeedback?: string;
  report?: PanelReport;
  recording?: PanelRecording | null;
};

export type PanelUpdate = { type: 'state'; state: PanelState | null; traffic?: PanelTraffic }
  | { type: 'report-copy'; tabId: number; id: number; chunk: string; done: boolean };
export type PanelRequest =
  | { type: 'watch'; windowId: number }
  | { type: 'network-detail'; tabId: number; id: number }
  | { type: 'copy-report'; tabId: number; id: number }
  | { type: 'evidence'; tabId: number; action: PanelAction }
  | { type: 'give-back-draft'; tabId: number; text: string }
  | { type: 'give-back-pick'; tabId: number }
  | { type: 'give-back-cancel-pick'; tabId: number }
  | { type: 'give-back-remove-pointer'; tabId: number; id: string }
  | { type: 'control'; tabId: number; action: PanelControl };
