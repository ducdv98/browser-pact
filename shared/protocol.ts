import type { FirefoxApproval, FirefoxReply } from './firefox-commands.ts';

export const PROTOCOL_VERSION = 2;

export const ERROR_CODES = [
  'BAD_REQUEST',
  'UNAUTHORIZED',
  'EXTENSION_NOT_CONNECTED',
  'SPACE_NOT_FOUND',
  'SPACE_NAME_IN_USE',
  'SPACE_CLOSED',
  'TAB_NOT_FOUND',
  'TAB_NOT_IN_SPACE',
  'TAB_NOT_MANAGED',
  'TAB_PROTECTED',
  'TAB_CLOSED',
  'NOT_OWNER',
  'USER_IN_CONTROL',
  'AGENT_PAUSED_TIMEOUT',
  'STOPPED',
  'DEBUGGER_ATTACH_FAILED',
  'DEBUGGER_DETACHED',
  'PROTECTED_PAGE',
  'LOCAL_FILE',
  'CERT_ERROR',
  'CDP_ERROR',
  'CDP_METHOD_DENIED',
  'UNSUPPORTED',
  'TIMEOUT',
  'INPUT_INTERRUPTED',
  'INPUT_BLOCKED',
  'ELEMENT_NOT_FOUND',
  'ELEMENT_AMBIGUOUS',
  'ELEMENT_NOT_ACTIONABLE',
  'PAGE_NAVIGATED',
  'FFMPEG_MISSING',
  'INTERNAL',
] as const;

export type ErrorCode = typeof ERROR_CODES[number];
export type JsonValue = null | boolean | number | string | JsonObject | JsonValue[];
export type JsonObject = { [key: string]: JsonValue };

export type PanelReport = {
  revision: number;
  shortened?: boolean;
  report: {
    title: string;
    hypothesis: string;
    attempts: { reproduced: number; total: number };
    giveBackNotes?: ReportGiveBackNote[];
    steps: {
      title: string;
      how?: string;
      expect?: string;
      actions: { op: string; detail: string }[];
      notes: string[];
      requests: { method: string; url: string; status: number | string; ms?: number; purpose?: string; count: number }[];
      keyRequests: {
        method: string;
        url: string;
        fields?: { name: string; expected?: string; actual?: string; note?: string }[];
      }[];
    }[];
  };
};

export type PanelRecording = { startedAt: number };
export type PanelAction = 'save-report' | 'stop-recording';
export const MAX_GIVE_BACK_NOTE_CHARS = 2_000;
export const MAX_GIVE_BACK_POINTERS = 5;
export type ElementPointerDescription = { kind: string; label: string; address: string };
export type ElementPointerTarget = { tabId: number; frameId: string; loaderId: string; backendNodeId: number };
export type ElementPointer = { id: string; description: ElementPointerDescription; target: ElementPointerTarget };
export type GiveBackNote = { id: string; text: string; sentAt?: number; pointers?: ElementPointer[] };
export type ReportGiveBackNote = { author: 'Person'; text: string; sentAt: number; pointers: ElementPointerDescription[] };
export type GiveBackNoteScope = { spaceId: number } | { tabId: number };
export type GiveBackNoteBatch = { spaceId: number; notes: GiveBackNote[] };
export type GiveBackNoteDelivery = { id: string; expiresAt: number };

export interface ProtocolError {
  code: ErrorCode;
  message: string;
  data?: JsonObject;
}

export interface ControlSnapshot {
  control: 'USER_CONTROL' | 'AGENT_CONTROL' | 'AGENT_PAUSED' | 'STOPPED';
  owner: string | null;
  ownerConnected: boolean;
  userReason: 'unclaimed' | 'takeover' | 'handoff' | 'released' | 'agent-disconnected' | null;
  actionRequired: string | null;
}

export interface TabSummary {
  tabId: number;
  openedBy: 'agent' | 'user';
  managed: boolean;
  url?: string;
  title?: string;
  active?: boolean;
}

export interface SpaceSummary extends ControlSnapshot {
  spaceId: number;
  name: string;
  windowId: number | null;
  groupId: number | null;
  createdBy: 'agent' | 'user';
  ownerName: string | null;
  statusText: string;
  error: string | null;
  tabs: TabSummary[];
  isolation: 'shared-profile';
  createdAt: number;
}

export type BrowserIdentity =
  | { key: 'chrome' | 'brave' | 'edge' | 'chromium' | 'firefox'; name: string }
  | { key: 'unknown'; name?: string };

export interface Hello {
  t: 'hello';
  protocol: number;
  token: string;
  agentKey: string;
  agentName: string;
  reconnectSecret?: string;
  browser?: 'firefox';
}

export interface UpdateStatus {
  state: 'checking' | 'downloading' | 'waiting-for-idle' | 'switching' | 'off' | 'failed' | 'up-to-date';
  reason?: string;
  version?: string;
}

export interface Welcome {
  t: 'welcome';
  agentKey: string;
  extensionReady: boolean;
  extensionVersion?: string | null;
  browser: BrowserIdentity;
  firefoxAgent?: true;
  version: string;
  protocol?: number;
  brokerProtocol?: number;
  update?: UpdateStatus;
}

export interface InputStep {
  method:
    | 'Input.dispatchMouseEvent'
    | 'Input.dispatchKeyEvent'
    | 'Input.insertText'
    | 'Input.dispatchDragEvent'
    | 'Input.dispatchTouchEvent'
    | 'Input.synthesizeScrollGesture'
    | 'Input.imeSetComposition'
    | 'Input.emulateTouchFromMouseEvent'
    | 'Input.synthesizePinchGesture'
    | 'Input.synthesizeTapGesture';
  params: JsonObject;
  sessionId?: string;
  delayMs?: number;
  drag?: 'pointer' | 'native';
  focus?: JsonObject;
}

/** One document of a frame, as `Page.getFrameTree` names it. Another document in the same frame has another `loaderId`. */
export interface InputDocument {
  frameId: string;
  loaderId: string;
  /** The CDP session of a frame that another process draws. */
  sessionId?: string;
}

interface SpaceIdArgs { spaceId: number }
interface TabIdArgs { tabId: number }

export interface OperationArgs {
  hello: Record<never, never>;
  capabilities: TabIdArgs;
  'spaces.list': { spaceId?: number };
  'spaces.create': { name: string; url?: string };
  'spaces.close': SpaceIdArgs;
  'spaces.switch': SpaceIdArgs;
  'spaces.rename': SpaceIdArgs & { name: string };
  'space.claim': SpaceIdArgs;
  'space.release': SpaceIdArgs;
  'space.resume': SpaceIdArgs;
  'space.handoff': SpaceIdArgs & { reason: string };
  'space.setStatus': SpaceIdArgs & { text: string };
  'space.markError': SpaceIdArgs & { message: string };
  'space.giveBackNote': GiveBackNoteScope;
  'space.authorizeGiveBackNotes': SpaceIdArgs & { throughNoteId: string };
  'space.readGiveBackNote': SpaceIdArgs & { deliveryId: string; delivered: boolean };
  'tabs.list': SpaceIdArgs;
  'tabs.create': SpaceIdArgs & { url?: string; active?: boolean };
  'tabs.close': TabIdArgs;
  'tabs.activate': TabIdArgs;
  'tabs.adopt': TabIdArgs;
  /** Firefox only. */
  'tabs.snapshot': TabIdArgs & { root?: import('./target.ts').TargetSpec };
  /** Firefox only. */
  'tabs.frames': TabIdArgs;
  /** Firefox only: has the tab's requests and console messages collected for its Owner. */
  'page.watch': TabIdArgs;
  /** Firefox only: the whole of the emulation and interception that the tab should have. */
  'page.settings': TabIdArgs & {
    emulation: import('./page-settings.ts').Emulation | null;
    rules: import('./page-settings.ts').InterceptRule[];
  };
  /** Firefox only: the body of one of the tab's requests. */
  'page.body': TabIdArgs & { requestId: string; data: 'request' | 'response' };
  /** Firefox only: gives a file input of the tab files of this computer. */
  'page.upload': TabIdArgs & { frameId?: string; element: import('./firefox-commands.ts').FirefoxElement; files: string[] };
  /** Firefox only: answers the tab's JavaScript dialog. */
  'page.dialog': TabIdArgs & { accept: boolean; promptText?: string };
  /** Firefox only: runs a tool's script in a sandbox of one frame. */
  'page.script': TabIdArgs & { frameId?: string; script: import('./firefox-commands.ts').PageScript };
  'tabs.navigate': TabIdArgs & {
    url?: string;
    reload?: boolean;
    ignoreCache?: boolean;
    waitUntil?: 'load' | 'commit' | 'none';
    timeoutMs?: number;
    waitFor?: string;
  };
  'downloads.list': SpaceIdArgs;
  cdp: TabIdArgs & { method: string; params: JsonObject; sessionId?: string; deadlineMs?: number; frameId?: string; evaluate?: boolean };
  'input.batch': TabIdArgs & {
    steps: InputStep[]; label?: string; deadlineMs?: number;
    /** The documents that the targets were found in. If one is not there any more, no step goes to a document that came since. */
    documents?: InputDocument[];
    /** The input was made for the page as it is now. If a pause comes before it, it fails instead of going out after Resume. */
    aimed?: boolean;
    /** The action whose text the batch belongs to. The focus that one action noted does not count for another. */
    typing?: string;
  };
  screenshot: TabIdArgs & JsonObject;
  'record.state': TabIdArgs & { mode: 'live' | 'clean' | null };
  'panel.report': TabIdArgs & { report?: PanelReport; recording?: PanelRecording | null };
  'panel.report-copy': TabIdArgs & { requestId: string; chunk: string; done: boolean };
  /** Ends what waits of a run, or one request by its `cancelId`. */
  'run.cancel': { runId: string };
}

export type Operation = keyof OperationArgs;

export type Request<Op extends Operation = Operation> = {
  [Name in Op]: {
    t: 'req';
    id: number;
    op: Name;
    args: OperationArgs[Name] & { runId?: string; cancelId?: string };
  };
}[Op];

export type Response<Result = unknown> = { t: 'res'; id: number } & (
  | { ok: true; result: Result }
  | { ok: false; error: ProtocolError }
);

export type FirefoxDownload = { t: 'firefox.download'; download: string } & (
  | { state: 'in_progress'; tabId: number; url: string; filename: string }
  | { state: 'complete' | 'interrupted'; filename?: string; bytes: number });

/** Firefox only: what a managed tab's top document does, which the Agent has no other way to hear of. */
export type NavigationEvent = { type: 'navigation'; tabId: number; phase: 'start' | 'commit' | 'done' | 'same-document' | 'popup'; url: string };

export interface FirefoxPageEvent {
  type: 'firefox-page'; tabId: number; method: 'request' | 'response' | 'done' | 'console' | 'lifted' | 'dialog' | 'dialog-closed' | 'chooser'; params: JsonObject;
}
export type AgentEvent =
  | NavigationEvent
  | FirefoxPageEvent
  | { type: 'cdp'; tabId: number; sessionId?: string; method: string; params: JsonObject }
  | { type: 'control'; space: SpaceSummary }
  | { type: 'space-closed'; spaceId: number; reason?: string }
  | { type: 'tab-closed'; tabId: number; spaceId: number; code?: ErrorCode; reason?: string }
  | { type: 'tab-removed'; tabId: number; spaceId: number; reason: string }
  | { type: 'debugger-detached'; tabId: number; reason: string }
  | { type: 'debugger-attached'; tabId: number }
  | { type: 'extension'; connected: boolean }
  | { type: 'give-back-note-sent'; spaceId: number; note: GiveBackNote }
  | { type: 'panel'; tabId: number; action: PanelAction }
  | { type: 'panel-report-copy'; tabId: number; requestId: string };

export type ClientToBroker = Hello | Request;
export type BrokerToClient = Welcome | Response
  /** A piece of the JSON of a large result. The reply that follows the last one ends it. */
  | { t: 'part'; id: number; data: string }
  | { t: 'bye'; error: ProtocolError }
  | { t: 'evt'; event: AgentEvent };

type Liveness = { t: 'ping' | 'pong'; n: number };

export type BrokerToExtension = Liveness | (Request & { agentKey: string }) | FirefoxReply
  | { t: 'features'; focusGuard: boolean; display?: 'x11' | 'wayland' | 'other' }
  | ({ t: 'update' } & UpdateStatus)
  | { t: 'agent'; agentKey: string; agentName: string; connected: boolean; reconnectProof?: string }
  | { t: 'quietDone'; id: number; ok: boolean }
  | { t: 'idle?'; id: number }
  | { t: 'prepare'; id: number }
  | { t: 'unreserve' }
  | { t: 'reload'; reason: string }
  /** The Session holder is gone, so nothing can be sent to Firefox any more. */
  | { t: 'firefox.lost' }
  /** Firefox only: a JavaScript dialog of a tab that an Agent drives opened or closed. */
  | { t: 'firefox.dialog'; tabId: number; open: boolean }
  /** Firefox only: a download that a page of such a tab started, and how it ended. */
  | FirefoxDownload;

export type ExtensionToBroker = Liveness | Response | FirefoxApproval
  /** Firefox only: what an Agent may see and change of a tab starts and ends. */
  | { t: 'firefox.watch'; context: string; tabId: number; agentKey: string }
  | { t: 'firefox.lift'; context: string }
  | { t: 'ready'; extensionVersion: string; protocol: number; layout: 'release' | 'dev' }
  | { t: 'evt'; agentKey: string | null; event: AgentEvent }
  | { t: 'quiet'; id: number; ms: number; expires?: number }
  | { t: 'idle'; id: number; idle: boolean }
  | { t: 'prepared'; id: number; ok: boolean; reason?: string }
  | { t: 'reloadDeclined'; reason: string };
