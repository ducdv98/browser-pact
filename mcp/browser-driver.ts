import type { Point } from '../shared/drag-paths.ts';
import { isLocalUrl, LOCAL_URL_MESSAGE } from '../shared/local-url.ts';
import { ProtocolFailure } from '../shared/protocol-error.ts';
import type { ElementPointerTarget, ErrorCode, JsonObject, SpaceSummary } from '../shared/protocol.ts';
import type { Emulation, InterceptRule } from './emulation-settings.ts';
import type { Modal, Toggles } from './page-scripts.ts';
import type { ReceiptRequest, RequestRecord } from './receipt.ts';

declare const remoteHandle: unique symbol;
declare const documentHandle: unique symbol;

/** A reference in a browser's script realm, usable by the driver that returned it. */
export type RemoteHandle = { readonly [remoteHandle]: true };
/** Identity of a particular document, used to keep queued input on the page it was aimed at. */
export type DocumentHandle = { readonly [documentHandle]: true };

export interface FrameInfo { frameId: string }
export interface FrameDescription extends FrameInfo {
  parentFrameId?: string;
  name: string;
  url: string;
  owner?: string;
  ownerElement?: string;
}

export interface Resolved {
  point: Point;
  desc: string;
  /** Where the target was found. A point has no document or handle. */
  document?: DocumentHandle;
  handle?: RemoteHandle;
  disabled: boolean;
  tag: string;
  inFrame: boolean;
  box?: Box;
  toggles?: Toggles;
  aria?: boolean;
  hidden?: boolean;
  password?: boolean;
}

export interface NetRecord extends RequestRecord {
  id: string;
  headers?: JsonObject;
  postData?: string;
  hasPostData?: boolean;
  responseHeaders?: JsonObject;
  statusText?: string;
  mimeType?: string;
  finishedAt?: number;
  respondedAt?: number;
  startedMs: number;
}

export interface ConsoleEntry { seq: number; kind: 'console' | 'exception' | 'log'; level: string; text: string; stack?: unknown; url?: string }
export interface NavigationCount { navigations: number; sameDocument: number }

/** Page observations and bookkeeping shared by the tools for one managed tab. */
export interface TabState extends NavigationCount {
  lastPointer?: Point;
  tabId: number;
  net: Map<string, NetRecord>;
  console: ConsoleEntry[];
  lastUrl?: string;
  lastTitle?: string;
  dialog?: { type: string; message: string; defaultPrompt?: string; url?: string; told?: boolean };
  emulation?: Emulation;
  rules: InterceptRule[];
  ruleCounter: number;
  pausedAt?: number;
  pauses: number;
  /** Why the rules and the emulation are not in force, although they are kept. */
  notInForce?: string;
  /** What the last emulation asked for and this browser cannot do. */
  emulationUnavailable?: string[];
  windowOpens: number;
  watcher?: Promise<RemoteHandle>;
  topDocument?: DocumentHandle;
  /** Another document was asked for, which has neither come nor been given up. */
  navigating?: { at: number; tool?: string };
  /** The last tool that can navigate the page itself and when it was at work. */
  navigator?: { name: string; running: number; endedAt: number };
  byTool: NavigationCount & { name?: string };
  wentTo?: string;
  lastReceipt?: {
    at: number; lookedAt: number; modal: boolean; windowOpens: number; tabs: Set<number>; requests: boolean;
    byTool: NavigationCount;
  } & NavigationCount;
  late?: {
    navigated?: true | 'same-document'; url?: string; modal?: Modal; popups?: { tabId: number; url: string }[]; requests?: ReceiptRequest[];
  };
  unclear?: { tool: string; navigated: true | 'same-document' };
}

export interface NavigateOptions {
  tabId: number;
  url?: string;
  reload?: boolean;
  ignoreCache?: boolean;
  waitUntil?: 'load' | 'commit' | 'none';
  timeoutMs: number;
  waitFor?: string;
}

export function validateNavigationTarget({ url, reload }: Pick<NavigateOptions, 'url' | 'reload'>) {
  if ((url !== undefined) === (reload === true)) fail('BAD_REQUEST', 'Pass exactly one of url or reload.');
  if (isLocalUrl(url)) fail('BAD_REQUEST', LOCAL_URL_MESSAGE);
}

export interface EvaluateOptions {
  frameId?: string; awaitPromise?: boolean; json?: boolean; deadlineMs?: number;
  /** The code is the Agent's, not a tool's own. */
  agent?: boolean;
}
export interface CallOptions { deadlineMs?: number; outsideRun?: boolean }

export interface SnapshotOptions { scope: 'viewport' | 'full_page'; maxLines?: number; root?: string }
export interface PagePlace { url: string; title: string }

export interface InputOptions {
  label?: string;
  /** The page and target documents must still be current when the input reaches them. */
  documents?: (DocumentHandle | undefined)[];
  /** A pause before input can invalidate its aim. The tool will find its target again. */
  aimed?: boolean;
  /** Joins the click on a field with the text that is meant for it. */
  typing?: string;
}
export interface ClickOptions extends InputOptions {
  button: 'left' | 'right' | 'middle';
  clickCount: number;
  humanlike: boolean;
  from?: Point;
}
export interface TypeOptions {
  text: string;
  clear: boolean;
  slowly: boolean;
  submit: boolean;
  hasTarget: boolean;
}

interface Box extends Point { width: number; height: number }
export interface ScreenshotOptions {
  format: 'png' | 'jpeg' | 'webp';
  quality?: number;
  fullPage?: boolean;
  hiDpi?: boolean;
  includeOverlay?: boolean;
  clip?: Box;
}
export interface Screenshot {
  data: string;
  mimeType: string;
  scale: number;
  viewport: { width: number; height: number };
  fullPage: boolean;
  clip?: { width: number; height: number };
  contentSize?: { width: number; height: number };
}
export interface Download { id: number; filename: string; url: string; state: string; bytes: number; startedAt: number }
export interface ResponseBody { body: string; base64Encoded: boolean }
export interface RequestBody { postData: string; base64Encoded?: boolean }
export interface BodyReadOptions { deadlineMs: number; timeoutMs: number }

export interface BrowserDriver {
  readonly ownTabs: Set<number>;
  tab(tabId: number): TabState;
  knownTab(tabId: number): TabState | undefined;
  ensureTab(tabId: number): Promise<TabState>;
  /** For a tool that reads what the tab has done: starts collecting it, where `ensureTab` does not. */
  observe?(tabId: number): Promise<TabState>;
  /** Runs the tool under the Space's control state and tracks its work on the page. */
  onPage<T>(name: string, tabId: number, run: () => Promise<T>): Promise<T>;
  spaceOfTab(tabId: number): Promise<SpaceSummary | undefined>;
  watchControl(tabId: number, options: { spaceId?: number; allowPause: boolean }): { failed: Promise<never>; dispose(): void };
  time(state: TabState): number;
  goOn(state: TabState): void;
  resumed(state: TabState): Promise<void>;

  navigate(options: NavigateOptions): Promise<JsonObject>;
  evaluate<T = unknown>(tabId: number, code: string, options?: EvaluateOptions): Promise<T>;
  evaluateForTool(tabId: number, code: string, options: Pick<EvaluateOptions, 'frameId' | 'deadlineMs'> & { awaitPromise: boolean }): Promise<unknown>;
  /** Evaluates in the top document, optionally in a named sandbox. */
  evaluateHandle(tabId: number, code: string, sandbox?: string): Promise<RemoteHandle>;
  callFunction<T = unknown>(tabId: number, handle: RemoteHandle, fn: string, args?: unknown[], options?: CallOptions): Promise<T>;
  callFunctionHandle(tabId: number, handle: RemoteHandle, fn: string, args: unknown[]): Promise<RemoteHandle>;
  releaseHandle(tabId: number, handle: RemoteHandle): Promise<unknown>;
  isDocumentGone(error: unknown): boolean;
  frames(tabId: number): Promise<FrameInfo[]>;
  listFrames(tabId: number): Promise<{ frames: FrameDescription[] }>;
  resolve(tabId: number, target: string, options?: { force?: boolean; dropTarget?: boolean }): Promise<Resolved>;
  pointerRef(target: ElementPointerTarget): string;
  snapshot(tabId: number, options: SnapshotOptions): Promise<{ text: string; page: PagePlace }>;
  pageState(tabId: number): Promise<PagePlace>;

  click(tabId: number, at: Point, options: ClickOptions): Promise<unknown>;
  movePointer(tabId: number, at: Point, options: InputOptions, record?: boolean): Promise<unknown>;
  wheel(tabId: number, at: Point, dx: number, dy: number, options: InputOptions): Promise<unknown>;
  /** Prepare the input before waiting for the page so a retry after Pause can send it again. */
  prepareTyping(options: TypeOptions): (tabId: number, input: InputOptions) => Promise<unknown>;
  prepareKeyPress(keys: string, repeat: number): (tabId: number, options: InputOptions) => Promise<unknown>;
  checkDragTargets(from: Resolved, to: Resolved): void;
  drag(tabId: number, from: Point, to: Point, options: InputOptions): Promise<'pointer' | 'html5' | undefined>;
  viewportCenter(tabId: number): Promise<Point>;

  screenshot(tabId: number, options: ScreenshotOptions, timeoutMs?: number): Promise<Screenshot>;
  answerDialog(tabId: number, accept: boolean, promptText?: string): Promise<{ handled: string; accepted: boolean }>;
  setFiles(tabId: number, input: RemoteHandle, files: string[]): Promise<unknown>;
  /** A script that opens a JavaScript dialog returns only once the dialog is answered. */
  readonly scriptsWaitForDialogs?: boolean;
  /** Observe the chooser opened by the tool's click and supply its files. Returns what the Agent must still be told. */
  uploadThroughChooser(tabId: number, files: string[], open: () => Promise<unknown>): Promise<string | void>;
  downloads(spaceId: number): Promise<Download[]>;
  capabilities(tabId: number): Promise<unknown>;
  pageEnvironment(tabId: number): Promise<{ page: { url: string; width: number; height: number }; browser: string }>;

  onRequestFinished(listener: (tabId: number, requestId: string) => void): void;
  responseBody(tabId: number, request: NetRecord, options?: BodyReadOptions): Promise<ResponseBody>;
  requestBody(tabId: number, request: NetRecord, options: BodyReadOptions): Promise<RequestBody>;
  changeSettings(state: TabState, change: () => Partial<Pick<TabState, 'emulation' | 'rules'>>): Promise<void>;
  leaving(state: TabState): boolean;
  leftPage(state: TabState): Promise<void>;
  inFlight(state: TabState): number;
  requestsDone(state: TabState, limitMs: number): Promise<void>;
  requestedSince(state: TabState, since: number): boolean;
  lastActivity(state: TabState): number;
  requestSummary(state: TabState, since: number, until?: number): { requests: ReceiptRequest[]; telemetry: number };
  mask<T>(value: T): T;
}

export function fail(code: ErrorCode, message: string, data?: JsonObject): never {
  throw new ProtocolFailure({ code, message, ...(data ? { data } : {}) });
}
