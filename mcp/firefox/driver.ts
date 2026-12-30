import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { setTimeout as delay } from 'node:timers/promises';
import { maskCredentials } from '../../shared/credential-mask.ts';
import { firefoxNavigationUrl } from '../../shared/firefox-commands.ts';
import type { FirefoxFrame } from '../../shared/firefox-commands.ts';
import { ProtocolFailure } from '../../shared/protocol-error.ts';
import type { JsonObject, SpaceSummary } from '../../shared/protocol.ts';
import { fail, validateNavigationTarget } from '../browser-driver.ts';
import type {
  BrowserDriver, ClickOptions, ConsoleEntry, NetRecord, ResponseBody, EvaluateOptions, CallOptions, DocumentHandle, InputOptions, NavigateOptions, RemoteHandle,
  Resolved, ScreenshotOptions, Screenshot, SnapshotOptions, TabState, TypeOptions, Download,
} from '../browser-driver.ts';
import { frameContentBox, transformOf } from '../../extension/src/frame-box.ts';
import { inputDeadlineMs } from '../../shared/input-deadline.ts';
import { clickSteps, moveStep, pressSteps, typingSteps, wheelStep } from '../../shared/input-steps.ts';
import { buildDragPaths } from '../../shared/drag-paths.ts';
import type { Point } from '../../shared/drag-paths.ts';
import type { FirefoxElement, PageScript } from '../../shared/firefox-commands.ts';
import type { AgentEvent, ElementPointerTarget, InputStep } from '../../shared/protocol.ts';
import { actionability, checkMatches, declaration, elementState, expression, fieldDeps, findElements } from '../page-scripts.ts';
import type { Actionable, MatchInfo, TargetSpec } from '../page-scripts.ts';
import type { BrokerClient } from '../broker-client.ts';
import { consoleScript } from './console-script.ts';
import type { ScriptReply } from './console-script.ts';
import { ambiguousTarget, coveredTarget, fromTargetError, notFoundTarget, parseTarget, removedTarget, staleRef } from '../selector-errors.ts';
import { buildSnapshot, createSnapshotRefs } from '../snapshot.ts';
import {
  CONSOLE_LIMIT, inFlight, lastActivity, NETWORK_LIMIT, requestedSince, requestSummary,
} from '../request-log.ts';
import { agentTime, followPause, goOn, resumed, runOnPage, sendInput, watchControl, refuseUntoldDialog } from '../control-watch.ts';
import type { SnapshotDocument, SnapshotRefs } from '../snapshot.ts';
import { ensureFirefox } from '../start-firefox.ts';

const tools = new Set([
  'spaces_create', 'spaces_list', 'spaces_rename', 'spaces_switch', 'spaces_close',
  'browser_tabs', 'browser_navigate', 'browser_snapshot', 'browser_frames',
  'space_claim', 'space_release', 'space_handoff', 'space_resume', 'space_wait_for_control', 'space_status',
  'space_mark_error',
  'browser_click', 'browser_type', 'browser_press', 'browser_hover', 'browser_scroll', 'browser_select',
  'browser_network', 'browser_console', 'browser_intercept', 'browser_emulate',
  'browser_drag', 'browser_upload', 'browser_dialog', 'browser_downloads',
  'browser_screenshot', 'browser_evaluate', 'browser_wait', 'browser_run', 'browser_report', 'browser_capabilities',
]);

/** The tools that need what only Chrome's debugger gives. */
const LEFT_OUT = ['browser_cdp', 'browser_events', 'browser_trace', 'browser_debug', 'browser_record'];

/** The tools that act on a page, which must not happen while its rules and emulation are not in force. */
const ACTING_TOOLS = new Set(['click', 'type', 'press', 'select', 'drag', 'hover', 'scroll', 'upload', 'navigate', 'evaluate']
  .map((name) => `browser_${name}`));
const SEARCHED_FRAMES = 50;
/** How long a page that asked for another document may show no sign of loading it before that is given up. */
const NAVIGATION_LIMIT_MS = 1_000;

/** How long the click of an upload has to ask for a file. */
const CHOOSER_MS = 8_000;

/**
 * Runs among the page's scripts. The file picker of Firefox is a window that nothing here can close, so the click that
 * would open it is cancelled and the input that it was for is kept. An input outside the document makes a click that no
 * listener of the window hears.
 *
 * The trap stays until the upload takes it out, or the Broker does at Take over or Stop. A Pause can hold the click back
 * for long, so only a trap that both have lost ends by itself.
 */
export function catchChooser() {
  const slot = Symbol.for('browser-pact.chooser');
  const holder = globalThis as { [slot]?: { found: HTMLInputElement | null; stop(): void } };
  // An input that a dialog kept the last upload from getting is still waiting for its files.
  let found = holder[slot]?.found ?? undefined;
  holder[slot]?.stop();
  const until = Date.now() + 600_000;
  const over = () => Date.now() > until;
  const isFileInput = (node: unknown): node is HTMLInputElement =>
    node instanceof HTMLInputElement && node.type === 'file' && !node.disabled;
  const clicked = (event: Event) => {
    const [target] = event.composedPath();
    if (over() || !isFileInput(target)) return;
    event.preventDefault();
    found ??= target;
  };
  const proto = HTMLInputElement.prototype;
  const { click, showPicker } = proto;
  // `click` is inherited, so what is put here has to be taken away again, not written back.
  const owned = (['click', 'showPicker'] as const).map((name) => [name, Object.getOwnPropertyDescriptor(proto, name)] as const);
  proto.click = function (this: HTMLInputElement) {
    if (!over() && isFileInput(this) && !this.isConnected) found ??= this;
    else click.call(this);
  };
  proto.showPicker = function (this: HTMLInputElement) {
    if (!over() && isFileInput(this)) found ??= this;
    else showPicker.call(this);
  };
  addEventListener('click', clicked, true);
  const trap = {
    get found() { return found ?? null; },
    stop() {
      for (const [name, descriptor] of owned) {
        if (descriptor) Object.defineProperty(proto, name, descriptor);
        else delete (proto as Partial<HTMLInputElement>)[name];
      }
      removeEventListener('click', clicked, true);
      delete holder[slot];
    },
  };
  holder[slot] = trap;
  return trap;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** WebDriver reads these code points as keys such as Enter, so as text they would do something else than arrive. */
function refuseSpecialKeys(text: string) {
  if (/[\uE000-\uF8FF]/.test(text)) {
    fail('UNSUPPORTED', 'Firefox takes the private use characters U+E000 to U+F8FF for special keys, so they cannot be typed or pressed.');
  }
}

interface FirefoxHandle extends RemoteHandle { handle: string; frameId?: string; realm?: 'page' }
interface FirefoxDocument extends DocumentHandle { frameId: string; loaderId: string }
type FirefoxTab = TabState & { pausedMs: number; control?: string; actedAt: number; changing?: Promise<unknown> };

/** A `root` selector, parsed. A point selects no element. */
function specOf(root: string) {
  const parsed = parseTarget(root);
  return parsed.kind === 'spec' ? parsed.spec
    : fail('BAD_REQUEST', `${root} is not a valid root. Use a ref or a selector.`);
}

export function firefoxSelected(home: string) {
  const path = join(home, 'settings.json');
  let contents: string;
  try {
    contents = readFileSync(path, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return false;
    throw new Error(`Could not read ${path} (${code ?? 'unknown error'}).`);
  }
  let settings: unknown;
  try {
    settings = JSON.parse(contents);
  } catch {
    throw new Error(`Invalid JSON in ${path}.`);
  }
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
    throw new Error(`Invalid settings in ${path}. Expected a JSON object.`);
  }
  return 'browser' in settings && settings.browser === 'firefox';
}

interface Refs {
  refs: SnapshotRefs;
  /** The top document they were given out for. */
  token?: string;
}

function documentOf({ frameId, parentFrameId, owner, document }: FirefoxFrame): SnapshotDocument {
  return {
    sessionId: document.token, frameId,
    ...(parentFrameId && owner ? { ownerBackendNodeId: owner.id, ownerSessionId: owner.token } : {}),
    nodes: document.nodes.map(([id, role, name, value, properties, , , childIds]) => ({
      nodeId: String(id), backendDOMNodeId: id, role: { value: role }, name: { value: name },
      ...(value === null ? {} : { value: { value } }),
      properties: properties.map(([property, set]) => ({ name: property, value: { value: set } })),
      childIds: childIds.map(String),
    })),
    dom: new Map(document.nodes.map(([id, , , , , attributes, inViewport]) =>
      [id, { ...(attributes ? { attributes } : {}), inViewport }])),
  };
}

/** The ref of the one element that `root` selects, with the choices and errors a target has. */
function rootRef(root: string, frames: FirefoxFrame[], refs: SnapshotRefs) {
  const found = frames.flatMap(({ frameId, document, match }) => {
    if (!match) return [];
    if ('invalid' in match) return fail('BAD_REQUEST', `${root} is not a valid target: ${match.invalid}`);
    return match.total ? [{ frameId, token: document.token, ...match }] : [];
  });
  const withVisible = found.filter(({ visibleCount }) => visibleCount > 0);
  const pool = withVisible.length ? withVisible : found;
  const total = pool.reduce((sum, match) => sum + (withVisible.length ? match.visibleCount : match.total), 0);
  if (!total) fromTargetError(notFoundTarget(root));
  if (total > 1) {
    const candidates = pool.flatMap(({ info }) => info.filter((item) => !withVisible.length || item.visible));
    const unlisted = Array.from({ length: Math.max(0, total - candidates.length) },
      () => ({ role: 'element', field: false, password: false, containsField: false, visible: true }));
    fromTargetError(ambiguousTarget(root, [...candidates, ...unlisted]));
  }
  const [hit] = pool;
  return `@${refs.allocate(hit.token, hit.id!, 'element', '', hit.frameId)}`;
}

// As in Chrome: a note can stay in the conversation, so a pointer's ref is never given out again, and these have their
// own range, which keeps the refs of Snapshots short.
let nextPointerRef = 1_000_001;

export class FirefoxDriver implements BrowserDriver {
  readonly broker: BrokerClient;
  readonly ownTabs = new Set<number>();
  private readonly tabs = new Map<number, FirefoxTab>();
  private readonly refs = new Map<number, Refs>();
  /** The refs given to what the Person pointed at. They outlast the Snapshot's refs of a document. */
  private readonly pointers = new Map<number, ElementPointerTarget>();
  private startup?: Promise<void>;
  private consoleSeq = 0;
  readonly scriptsWaitForDialogs = true;
  /** The uploads that wait to hear of a file chooser that did open. */
  private readonly choosers = new Map<number, (chooser: { frameId: string; element: string }) => void>();

  private readonly requestFinishedListeners = new Set<(tabId: number, requestId: string) => void>();
  private browserConnected = false;
  private readonly freezeReport: () => void;

  constructor(broker: BrokerClient, { freezeReport = () => {} }: { freezeReport?: () => void } = {}) {
    this.freezeReport = freezeReport;
    this.broker = broker;
    broker.on('event', (event) => this.onEvent(event));
  }

  private onEvent(event: AgentEvent) {
    if (event.type === 'tab-closed' || event.type === 'tab-removed') {
      this.tabs.delete(event.tabId);
      this.refs.delete(event.tabId);
      this.ownTabs.delete(event.tabId);
      for (const [ref, target] of this.pointers) if (target.tabId === event.tabId) this.pointers.delete(ref);
    } else if (event.type === 'extension' && !event.connected) {
      this.tabs.clear();
      this.refs.clear();
      this.ownTabs.clear();
      // A report holds what was captured from the browser that is gone.
      if (this.browserConnected) this.freezeReport();
      this.browserConnected = false;
    } else if (event.type === 'extension') {
      this.browserConnected = true;
    } else if (event.type === 'control') {
      for (const { tabId } of event.space.tabs) {
        const state = this.tabs.get(tabId);
        if (!state) continue;
        const returned = event.space.control === 'AGENT_CONTROL' && state.control !== undefined && state.control !== 'AGENT_CONTROL';
        followPause(state, event.space.control);
        // Emulation and interception are lifted while the Person drives; put them back when control returns.
        if (returned && (state.emulation || state.rules.length)) {
          void this.restore(state).catch(() => undefined);
        }
      }
    } else if (event.type === 'firefox-page') {
      // What a tab does while a tool opens its page is heard before any tool has asked about the tab. A lift can
      // follow the tab's close, and leaves nothing to start.
      const state = event.method === 'lifted' ? this.tabs.get(event.tabId) : this.tab(event.tabId);
      if (state) this.onPageEvent(state, event.method, event.params as Record<string, any>);
    } else if (event.type === 'navigation') {
      const state = this.tabs.get(event.tabId);
      if (state) this.navigation(state, event);
    }
  }

  private navigation(state: FirefoxTab, { phase, url }: Extract<AgentEvent, { type: 'navigation' }>) {
    if (phase === 'start') state.navigating ??= { at: performance.now() };
    else if (phase === 'done') state.navigating = undefined;
    else if (phase === 'popup') state.windowOpens += 1;
    else {
      state[phase === 'commit' ? 'navigations' : 'sameDocument'] += 1;
      state.wentTo = url;
      if (phase === 'commit') {
        state.watcher = undefined;
        state.navigating = undefined;
      }
    }
  }

  private onPageEvent(state: FirefoxTab, method: string, params: Record<string, any>) {
    const now = performance.now();
    if (method === 'console') {
      state.console.push({ seq: ++this.consoleSeq, ...params as Omit<ConsoleEntry, 'seq'> });
      if (state.console.length > CONSOLE_LIMIT) state.console.shift();
    } else if (method === 'dialog') {
      state.dialog = { type: params.type, message: params.message, defaultPrompt: params.defaultPrompt };
    } else if (method === 'dialog-closed') {
      state.dialog = undefined;
    } else if (method === 'chooser') {
      this.choosers.get(state.tabId)?.(params as { frameId: string; element: string });
    } else if (method === 'lifted') {
      state.dialog = undefined;
      // Nothing more is heard of what had not ended.
      for (const record of state.net.values()) record.finishedAt ??= now;
    } else if (method === 'request') {
      const previous = state.net.get(params.id);
      if (previous && params.redirected) {
        state.net.delete(params.id);
        state.net.set(`${params.id}#${now}`, previous);
      }
      state.net.set(params.id, {
        id: params.id, method: params.method, url: params.url, type: params.type, headers: params.headers,
        hasPostData: params.hasPostData, startedAt: now, startedMs: Date.now(),
      });
      while (state.net.size > NETWORK_LIMIT) state.net.delete(state.net.keys().next().value!);
    } else {
      const record = state.net.get(params.id);
      if (!record) return;
      if (method === 'response') {
        Object.assign(record, {
          status: params.status, statusText: params.statusText, mimeType: params.mimeType,
          responseHeaders: params.headers, respondedAt: now, ms: Math.round(now - record.startedAt),
        });
      } else {
        record.finishedAt = now;
        record.failure = params.failure;
        record.postData = params.postData;
        if (params.failure) record.ms = Math.round(now - record.startedAt);
        else record.ms ??= Math.round(now - record.startedAt);
        for (const listener of this.requestFinishedListeners) listener(state.tabId, params.id);
      }
    }
  }

  /** Said before the arguments are looked at: no arguments make such a tool work. */
  refuse(name: string) {
    if (!tools.has(name)) {
      fail('UNSUPPORTED', `${name} is not available in Firefox. browser_capabilities lists the tools that are unavailable in Firefox.`);
    }
  }

  prepare(name: string, args: Partial<NavigateOptions> & { touch?: boolean; mobile?: boolean }) {
    if (name === 'browser_navigate') {
      validateNavigationTarget(args);
      if (args.timeoutMs !== undefined && args.timeoutMs < 0) fail('BAD_REQUEST', 'timeoutMs must be between 0 and 120000.');
      if (args.url !== undefined && !firefoxNavigationUrl(args.url)) {
        fail('PROTECTED_PAGE', 'Firefox protects this URL. Navigate to a web page.');
      }
    }
    if (name === 'browser_emulate') {
      const refused = (['touch', 'mobile'] as const).filter((option) => args[option]);
      if (refused.length) fail('UNSUPPORTED', `Emulating ${refused.join(' and ')} is unavailable in Firefox. Nothing was changed.`);
    }
    return this.startup ??= this.start().finally(() => { this.startup = undefined; });
  }

  private async start() {
    await ensureFirefox(this.broker.home);
    // The holder can report ready before the extension's native connection is ready.
    const deadline = performance.now() + 5_000;
    for (;;) {
      try {
        // A busy extension can take longer than a second to answer.
        await this.broker.request('hello', {}, 5_000);
      } catch (error) {
        if (!(error instanceof ProtocolFailure) || error.code !== 'EXTENSION_NOT_CONNECTED'
          || performance.now() >= deadline) throw error;
        await delay(50);
        continue;
      }
      return;
    }
  }

  tab(tabId: number): FirefoxTab {
    let tab = this.tabs.get(tabId);
    if (!tab) {
      tab = {
        tabId, pausedMs: 0, actedAt: 0, navigations: 0, sameDocument: 0, net: new Map(), console: [],
        rules: [], ruleCounter: 0, pauses: 0, windowOpens: 0, byTool: { navigations: 0, sameDocument: 0 },
      };
      this.tabs.set(tabId, tab);
    }
    return tab;
  }

  knownTab(tabId: number) { return this.tabs.get(tabId); }

  onPage<T>(name: string, tabId: number, run: () => Promise<T>) {
    const state = this.tabs.get(tabId);
    // The page to come has nothing to do with the last action.
    if (state && name === 'browser_navigate') state.lastReceipt = undefined;
    return runOnPage(this.broker, name, tabId, async () => {
      if (state) refuseUntoldDialog(state, name);
      if (ACTING_TOOLS.has(name)) await this.putBack(tabId);
      return run();
    });
  }

  /** Puts a tab's rules and emulation in force again, and notes why if Firefox does not take them. */
  private restore(state: FirefoxTab) {
    return this.changeSettings(state, () => ({ emulation: state.emulation, rules: state.rules })).catch((error: unknown) => {
      state.notInForce = error instanceof Error ? error.message : String(error);
      throw error;
    });
  }

  private async putBack(tabId: number) {
    const state = this.tabs.get(tabId);
    await state?.changing;
    if (state?.notInForce === undefined) return;
    await this.restore(state).catch((error: unknown) => {
      if (!(error instanceof ProtocolFailure)) throw error;
      throw new ProtocolFailure({
        code: error.code,
        message: 'The interception rules and emulation of this tab are not in force, because they could not be put back '
          + `after the Person had control. Nothing was done. ${error.message}`,
      });
    });
  }

  async spaceOfTab(tabId: number) {
    const { spaces } = await this.broker.request<{ spaces: SpaceSummary[] }>('spaces.list', {});
    return spaces.find((space) => space.tabs.some((tab) => tab.tabId === tabId));
  }

  watchControl(tabId: number, options: { spaceId?: number; allowPause: boolean }) {
    return watchControl(this.broker, tabId, options);
  }

  time(state: TabState) { return agentTime(state as FirefoxTab); }
  goOn(state: TabState) { goOn(this.broker, state); }
  resumed(state: TabState) { return resumed(this.broker, state); }

  /** Runs one function in browser-pact's sandbox of a frame. */
  private async script<T>(tabId: number, script: PageScript, frameId?: string): Promise<T> {
    const reply = await this.broker.request<{ value?: string; handle?: string }>('page.script',
      { tabId, script, ...(frameId ? { frameId } : {}) }, Math.max(70_000, (script.deadlineMs ?? 0) + 8_000));
    if (script.byHandle) {
      return { handle: reply.handle, ...(frameId ? { frameId } : {}), ...(script.realm ? { realm: script.realm } : {}) } as T;
    }
    return (reply.value === undefined ? undefined : JSON.parse(reply.value)) as T;
  }

  async evaluate<T = unknown>(tabId: number, code: string, { frameId, deadlineMs, agent, awaitPromise = false, json }: EvaluateOptions = {}) {
    if (!agent) return this.script<T>(tabId, { function: `function() { return (${code}\n); }`, deadlineMs }, frameId);
    const reply = await this.agentScript(tabId, code, { frameId, awaitPromise, deadlineMs });
    if ('thrown' in reply) fail('BAD_REQUEST', String(reply.thrown.description ?? 'Uncaught').split('\n')[0]);
    if (reply.unserializable !== undefined) return (json ? reply.unserializable === '-0' ? 0 : null : undefined) as T;
    return reply.value as T;
  }

  /** Runs what the Agent wrote, as a console does: an expression, or statements with the value of the last one. */
  private async agentScript(tabId: number, code: string, { frameId, awaitPromise, deadlineMs }: {
    frameId?: string; awaitPromise: boolean; deadlineMs?: number;
  }) {
    const source = consoleScript(code, awaitPromise);
    if (typeof source !== 'string') return { thrown: source };
    return this.script<ScriptReply>(tabId, { function: source, realm: 'agent', deadlineMs }, frameId);
  }

  /** One sandbox serves them all, so the name of one is not needed. */
  async evaluateHandle(tabId: number, code: string): Promise<RemoteHandle> {
    return this.script<FirefoxHandle>(tabId, { function: `function() { return (${code}\n); }`, byHandle: true });
  }

  callFunction<T = unknown>(tabId: number, handle: RemoteHandle, fn: string, args: unknown[] = [], { deadlineMs, outsideRun }: CallOptions = {}) {
    const { handle: id, frameId, realm } = handle as FirefoxHandle;
    const call = () => this.script<T>(tabId, { function: fn, realm, this: id, args: args.map((value) => ({ value })), deadlineMs }, frameId);
    return outsideRun ? this.broker.outsideRun(call) : call();
  }

  async callFunctionHandle(tabId: number, handle: RemoteHandle, fn: string, args: unknown[]): Promise<RemoteHandle> {
    const { handle: id, frameId, realm } = handle as FirefoxHandle;
    return this.script<FirefoxHandle>(tabId, { function: fn, realm, this: id, args: args.map((value) => ({ value })), byHandle: true }, frameId);
  }

  releaseHandle(tabId: number, handle: RemoteHandle) {
    const { handle: id, frameId, realm } = handle as FirefoxHandle;
    return this.script(tabId, { function: '', realm, disown: [id] }, frameId);
  }

  isDocumentGone(error: unknown) {
    return error instanceof ProtocolFailure && error.code === 'PAGE_NAVIGATED';
  }

  async navigate(options: NavigateOptions) {
    const result = await this.broker.request<JsonObject>('tabs.navigate', options, Math.max(60_000, options.timeoutMs + 5_000));
    // A leave-page warning, or a dialog of the page to come, holds the navigation.
    const { dialog } = this.tab(options.tabId);
    if (!dialog) return result;
    dialog.told = true;
    return { ...result, dialog: { type: dialog.type, message: dialog.message } };
  }

  async ensureTab(tabId: number) { return this.tab(tabId); }

  async observe(tabId: number) {
    const state = this.tab(tabId);
    await this.broker.request('page.watch', { tabId }, 70_000);
    return state;
  }

  private async read(op: 'tabs.snapshot' | 'tabs.frames', args: { tabId: number; root?: ReturnType<typeof specOf> }) {
    const reply = await this.broker.request<{ blank?: true; packed?: string }>(op, args, 70_000);
    if (!reply.packed) return undefined;
    const frames = JSON.parse(gunzipSync(Buffer.from(reply.packed, 'base64')).toString()) as FirefoxFrame[];
    let tab = this.refs.get(args.tabId);
    if (!tab) this.refs.set(args.tabId, tab = { refs: createSnapshotRefs() });
    // As in Chrome, a new document in the tab starts the refs again.
    const { token } = frames[0].document;
    if (tab.token !== undefined && tab.token !== token) tab.refs.clear();
    tab.token = token;
    return { frames, refs: tab.refs };
  }

  async snapshot(tabId: number, { scope, maxLines, root }: SnapshotOptions) {
    const spec = root === undefined || /^@\d+$/.test(root) ? undefined : specOf(root);
    const read = await this.read('tabs.snapshot', { tabId, ...(spec ? { root: spec } : {}) });
    if (!read) {
      const page = { url: 'about:blank', title: '' };
      return { text: buildSnapshot({ ...page, documents: [] }, { scope, refs: createSnapshotRefs() }), page };
    }
    const { frames, refs } = read;
    const page = { url: frames[0].document.url, title: frames[0].document.title };
    const pointed = spec || root === undefined ? undefined : this.pointed(tabId, Number(root.slice(1)));
    const rooted = spec ? rootRef(root!, frames, refs)
      : pointed ? `@${refs.allocate(pointed.sessionId, pointed.backendNodeId, 'element', '', pointed.frameId)}` : root;
    const documents = frames.map(documentOf);
    // Content of an iframe is in view when the iframe is. A parent comes before its frames.
    for (const document of documents) {
      if (document.ownerBackendNodeId === undefined) continue;
      const parent = documents.find(({ sessionId }) => sessionId === document.ownerSessionId);
      const inside = parent?.dom?.get(document.ownerBackendNodeId)?.inViewport ?? true;
      for (const info of document.dom!.values()) info.inViewport = inside;
    }
    let text = buildSnapshot({ ...page, documents }, { scope, refs, maxLines, root: rooted });
    const unread = frames.reduce((sum, frame) => sum + (frame.unread ?? 0), 0);
    if (unread) text += `\n(the content of ${unread} ${unread === 1 ? 'frame' : 'frames'} could not be read; take a new browser_snapshot)`;
    return { text, page };
  }

  async listFrames(tabId: number): ReturnType<BrowserDriver['listFrames']> {
    const read = await this.read('tabs.frames', { tabId });
    if (!read) return { frames: [] };
    return this.mask({
      frames: read.frames.map(({ frameId, parentFrameId, owner, document }) => ({
        frameId, ...(parentFrameId ? { parentFrameId } : {}), name: owner?.name || owner?.elementId || '', url: document.url,
        ...(owner ? {
          owner: `@${read.refs.allocate(owner.token, owner.id, 'iframe', '', parentFrameId)}`,
          ownerElement: `iframe${owner.elementId ? `#${owner.elementId}` : ''}${owner.name ? `[name="${owner.name}"]` : ''}`,
        } : {}),
      })),
    });
  }
  /** Finds the elements of a target in one frame. */
  private find(tabId: number, spec: TargetSpec, frameId: string) {
    return this.script<FirefoxHandle>(tabId, { function: `function() { return ${expression(findElements, [spec], fieldDeps)}; }`, byHandle: true }, frameId);
  }

  /** The element that a Snapshot or a frame list gave an ID in the document `token`, if that is still there. */
  private element(tabId: number, frameId: string, token: string, id: number) {
    return this.script<Partial<FirefoxHandle>>(tabId, {
      function: `function(token, id) {
        const state = globalThis[Symbol.for('browser-pact')];
        const element = state?.token === token ? state.targets.get(id)?.deref() : undefined;
        return element?.isConnected ? element : null;
      }`,
      args: [{ value: token }, { value: id }], byHandle: true,
    }, frameId);
  }

  /** Maps points of a frame's viewport into the top viewport, through the content box of each iframe around it. */
  private async toTopPoints(tabId: number, frame: FirefoxFrame, all: FirefoxFrame[], points: Point[]): Promise<Point[]> {
    const parent = all.find((item) => item.frameId === frame.parentFrameId);
    if (!parent || !frame.owner) return points;
    const owner = await this.element(tabId, parent.frameId, frame.owner.token, frame.owner.id);
    if (!owner.handle) fromTargetError(removedTarget());
    const [{ quad }, [width, height]] = await Promise.all([
      this.callFunction<{ quad: Point[] }>(tabId, owner as FirefoxHandle,
        declaration(function (this: HTMLIFrameElement) { return frameContentBox(this); }, { frameContentBox, transformOf })),
      this.evaluate<[number, number]>(tabId, '[innerWidth, innerHeight]', { frameId: frame.frameId }),
    ]);
    const [p0, p1, , p3] = quad;
    return this.toTopPoints(tabId, parent, all, points.map(({ x, y }) => ({
      x: p0.x + (p1.x - p0.x) * x / width + (p3.x - p0.x) * y / height,
      y: p0.y + (p1.y - p0.y) * x / width + (p3.y - p0.y) * y / height,
    })));
  }

  async resolve(tabId: number, targetText: string, options: { force?: boolean; dropTarget?: boolean } = {}): Promise<Resolved> {
    const parsed = parseTarget(targetText);
    if (parsed.kind === 'point') {
      return { point: { x: parsed.x, y: parsed.y }, desc: `point ${parsed.x},${parsed.y}`, disabled: false, tag: 'point', inFrame: false };
    }
    const read = await this.read('tabs.frames', { tabId });
    if (!read) fail('ELEMENT_NOT_ACTIONABLE', 'The tab is blank. Navigate to a web page first.');
    const { frames: all, refs } = read;
    const checkArgs: [boolean, boolean] = [options.force ?? false, options.dropTarget ?? false];
    let handle: FirefoxHandle;
    let frame: FirefoxFrame;
    let check: Actionable | undefined;
    if (parsed.kind === 'ref') {
      const entry = this.pointed(tabId, parsed.ref) ?? refs.get(parsed.ref);
      const found = entry && all.find((item) => item.frameId === entry.frameId && item.document.token === entry.sessionId);
      if (!found) fromTargetError(staleRef(parsed.text));
      frame = found;
      const element = await this.element(tabId, frame.frameId, frame.document.token, entry!.backendNodeId);
      if (!element.handle) fromTargetError(staleRef(parsed.text));
      handle = element as FirefoxHandle;
    } else {
      type Matches = { total: number; visibleCount: number; info: MatchInfo[]; check?: Actionable };
      const found: { frame: FirefoxFrame; list: FirefoxHandle; matches: Matches }[] = [];
      for (const [index, candidate] of all.slice(0, SEARCHED_FRAMES + 1).entries()) {
        try {
          const list = await this.find(tabId, parsed.spec, candidate.frameId);
          const matches = await this.callFunction<Matches>(tabId, list,
            declaration(checkMatches, { actionability, elementState, ...fieldDeps }), [all.length === 1, ...checkArgs]);
          if (matches.total) found.push({ frame: candidate, list, matches });
        } catch (error) {
          if (index === 0 && error instanceof ProtocolFailure && error.code === 'BAD_REQUEST') {
            fail('BAD_REQUEST', `${targetText} is not a valid target: ${error.message}`);
          }
          // What was in a frame that is gone is not there any more. The page around it is.
          if (index === 0 || !this.isDocumentGone(error)) throw error;
        }
      }
      const withVisible = found.filter(({ matches }) => matches.visibleCount > 0);
      const pool = withVisible.length ? withVisible : found;
      const total = pool.reduce((sum, { matches }) => sum + (withVisible.length ? matches.visibleCount : matches.total), 0);
      if (!total) fromTargetError(notFoundTarget(targetText));
      if (total > 1) {
        const candidates = pool.flatMap(({ matches }) => matches.info.filter((info) => !withVisible.length || info.visible));
        fromTargetError(ambiguousTarget(targetText, [...candidates, ...Array.from({ length: Math.max(0, total - candidates.length) },
          () => ({ role: 'element', field: false, password: false, containsField: false, visible: true }))]));
      }
      const [hit] = pool;
      frame = hit.frame;
      handle = await this.callFunctionHandle(tabId, hit.list, 'function() { return this[0]; }', []) as FirefoxHandle;
      if (!handle.handle) fromTargetError(removedTarget());
      check = hit.matches.check;
    }
    check ??= await this.callFunction<Actionable>(tabId, handle, declaration(actionability, { elementState, ...fieldDeps }), checkArgs);
    if (!check || check.removed) fromTargetError(removedTarget());
    if (check.coveredBy) fromTargetError(coveredTarget(check.coveredBy));
    const { x, y, width, height } = check.box;
    const [point, ...corners] = await this.toTopPoints(tabId, frame, all,
      [{ x: check.x, y: check.y }, { x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height }]);
    const left = Math.min(...corners.map((corner) => corner.x));
    const top = Math.min(...corners.map((corner) => corner.y));
    return {
      point, desc: check.desc, document: { frameId: frame.frameId, loaderId: frame.document.token } as FirefoxDocument,
      handle, disabled: check.disabled, tag: check.tag, inFrame: check.inFrame || !!frame.parentFrameId,
      toggles: check.toggles, aria: check.aria, hidden: check.hidden, password: check.password,
      box: {
        x: left, y: top,
        width: Math.max(...corners.map((corner) => corner.x)) - left, height: Math.max(...corners.map((corner) => corner.y)) - top,
      },
    };
  }

  /** The element behind a pointer's ref, in the shape of a Snapshot's refs. */
  private pointed(tabId: number, ref: number) {
    const target = this.pointers.get(ref);
    if (target?.tabId !== tabId) return;
    return { frameId: target.frameId, sessionId: target.loaderId, backendNodeId: target.backendNodeId };
  }

  private async send(tabId: number, steps: InputStep[], { documents, ...options }: InputOptions & { deadlineMs?: number }) {
    const state = this.tab(tabId);
    state.actedAt = performance.now();
    try {
      return await sendInput(this.broker, tabId, steps, { ...options, documents: documents as (FirefoxDocument | undefined)[] | undefined });
    } finally {
      state.actedAt = performance.now();
    }
  }

  click(tabId: number, at: Point, { button, clickCount, humanlike, from, ...options }: ClickOptions) {
    const steps = clickSteps(at, button, clickCount, humanlike, from);
    if (options.typing) steps[steps.length - 1].focus = { mark: true };
    return this.send(tabId, steps, options);
  }

  movePointer(tabId: number, at: Point, options: InputOptions) {
    return this.send(tabId, [moveStep(at)], options);
  }

  wheel(tabId: number, at: Point, dx: number, dy: number, options: InputOptions) {
    return this.send(tabId, [wheelStep(at, dx, dy)], options);
  }

  prepareTyping(typing: TypeOptions) {
    refuseSpecialKeys(typing.text);
    // BiDi has no key for a tab character: its Tab key moves the focus.
    if (typing.text.includes('\t')) fail('UNSUPPORTED', 'Typing a tab character is unavailable in Firefox. Press Tab with browser_press to move the focus.');
    const steps = typingSteps(typing, process.platform, true);
    return (tabId: number, options: InputOptions) => {
      if (!steps.length) return Promise.resolve();
      return this.send(tabId, steps, { ...options, deadlineMs: inputDeadlineMs(steps.length, typing.text.length) });
    };
  }

  prepareKeyPress(keys: string, repeat: number) {
    refuseSpecialKeys(keys);
    let steps: InputStep[];
    try { steps = pressSteps(keys, repeat, process.platform); } catch (error) { fail('BAD_REQUEST', (error as Error).message); }
    return (tabId: number, options: InputOptions) =>
      this.send(tabId, steps, { ...options, deadlineMs: inputDeadlineMs(steps.length) });
  }

  viewportCenter(tabId: number) {
    return this.evaluate<Point>(tabId, '({ x: innerWidth / 2, y: innerHeight / 2 })');
  }

  leaving(state: TabState) {
    if (state.navigating && performance.now() - state.navigating.at >= NAVIGATION_LIMIT_MS) state.navigating = undefined;
    return state.navigating !== undefined;
  }

  async leftPage(state: TabState) {
    while (this.leaving(state)) await sleep(25);
  }

  inFlight(state: TabState) { return inFlight(state); }
  async requestsDone(state: TabState, limitMs: number) {
    const deadline = performance.now() + limitMs;
    while (inFlight(state) > 0 && performance.now() < deadline) await sleep(25);
  }
  requestedSince(state: TabState, since: number) { return requestedSince(state, since); }
  lastActivity(state: TabState) { return lastActivity(state, (state as FirefoxTab).actedAt); }
  requestSummary(state: TabState, since: number, until?: number) { return requestSummary(state, since, until); }

  private body(tabId: number, request: NetRecord, data: 'request' | 'response') {
    return this.broker.request<ResponseBody>('page.body', { tabId, requestId: request.id, data }, 70_000);
  }

  responseBody(tabId: number, request: NetRecord) { return this.body(tabId, request, 'response'); }
  async requestBody(tabId: number, request: NetRecord) {
    const { body, base64Encoded } = await this.body(tabId, request, 'request');
    return { postData: body, base64Encoded };
  }

  /** One change after the other. A change that Firefox does not take is not kept. */
  changeSettings(state: TabState, change: () => Partial<Pick<TabState, 'emulation' | 'rules'>>): Promise<void> {
    const tab = state as FirefoxTab;
    const done = (tab.changing ?? Promise.resolve()).then(async () => {
      const next = { emulation: state.emulation, rules: state.rules, ...change() };
      // Firefox has no way to emulate these. A device preset asks for them among other things.
      const { touch, mobile, ...emulation } = next.emulation ?? {};
      const unavailable = Object.entries({ touch, mobile }).flatMap(([name, asked]) => asked ? [name] : []);
      next.emulation = next.emulation && emulation;
      await this.broker.request('page.settings',
        { tabId: state.tabId, emulation: next.emulation ?? null, rules: next.rules }, 70_000);
      Object.assign(state, next);
      state.notInForce = undefined;
      state.emulationUnavailable = unavailable.length ? unavailable : undefined;
    });
    tab.changing = done.catch(() => undefined);
    return done;
  }

  checkDragTargets(from: Resolved, to: Resolved) {
    const frame = ({ document }: Resolved) => (document as FirefoxDocument | undefined)?.frameId;
    if (from.document && to.document && frame(from) !== frame(to)) {
      fail('ELEMENT_NOT_ACTIONABLE', 'Dragging from one frame to another is unavailable in Firefox, so this drag was not started.');
    }
  }

  async drag(tabId: number, from: Point, to: Point, options: InputOptions) {
    await this.send(tabId, buildDragPaths(from, to).pointer, { ...options, deadlineMs: 15_000 });
    return 'pointer' as const;
  }

  async answerDialog(tabId: number, accept: boolean, promptText?: string) {
    const state = this.tab(tabId);
    const dialog = state.dialog;
    // Also without one that is known here: who may ask is for the extension to say.
    const answered = await this.broker.request<{ type?: string }>('page.dialog',
      { tabId, accept, ...(promptText === undefined ? {} : { promptText }) }, 20_000);
    if (state.dialog === dialog) state.dialog = undefined;
    return { handled: answered.type ?? dialog?.type ?? 'dialog', accepted: accept };
  }

  private giveFiles(tabId: number, element: FirefoxElement, frameId: string | undefined, files: string[]) {
    if (this.broker.toolCall) this.broker.toolCall.changing = true;
    return this.broker.request('page.upload', { tabId, element, files, ...(frameId ? { frameId } : {}) }, 70_000);
  }

  setFiles(tabId: number, input: RemoteHandle, files: string[]) {
    const { handle, frameId, realm } = input as FirefoxHandle;
    return this.giveFiles(tabId, { handle, realm }, frameId, files);
  }

  async uploadThroughChooser(tabId: number, files: string[], open: () => Promise<unknown>) {
    const state = this.tab(tabId) as FirefoxTab;
    const traps: FirefoxHandle[] = [];
    let opened: { frameId: string; element: string } | undefined;
    this.choosers.set(tabId, (chooser) => { opened ??= chooser; });
    const refuseDialog = () => {
      const { dialog } = state;
      if (!dialog) return;
      dialog.told = true;
      fail('ELEMENT_NOT_ACTIONABLE', `A JavaScript dialog (${dialog.type}) opened on the page: ${JSON.stringify(dialog.message)}. `
        + 'No files were given yet. Answer it with browser_dialog, then call browser_upload again.');
    };
    /** A dialog freezes the page, which then answers nothing more. */
    const unlessDialog = async <T>(asked: Promise<T>) => {
      void asked.catch(() => undefined);
      let done = false;
      const frozen = (async () => { while (!done && !state.dialog) await sleep(20); })();
      try {
        const answer = await Promise.race([asked, frozen as Promise<never>]);
        refuseDialog();
        return answer;
      } finally {
        done = true;
      }
    };
    /** Gives the files to the input that a trap has caught. */
    const give = async () => {
      for (const trap of traps) {
        const input = await unlessDialog(this.callFunctionHandle(tabId, trap, 'function() { return this.found; }', [])
          .catch((error: unknown) => { if (this.isDocumentGone(error)) return undefined; throw error; })) as FirefoxHandle | undefined;
        if (!input?.handle) continue;
        await this.setFiles(tabId, input, files);
        return true;
      }
      return false;
    };
    try {
      for (const { frameId } of (await this.listFrames(tabId)).frames) {
        try {
          traps.push(await unlessDialog(this.script<FirefoxHandle>(tabId,
            { function: `function() { return (${catchChooser})(); }`, byHandle: true, realm: 'page' }, frameId)));
        } catch (error) {
          if (!this.isDocumentGone(error)) throw error;
        }
      }
      if (await give()) return undefined;
      await open();
      refuseDialog();
      // The Agent's time: a Pause is not part of it.
      const deadline = agentTime(state) + CHOOSER_MS;
      do {
        goOn(this.broker, state);
        if (await give()) return undefined;
        if (opened) {
          await this.giveFiles(tabId, { sharedId: opened.element }, opened.frameId, files);
          return 'The page got the files, but a file chooser of Firefox opened too and may still be on the screen. Ask the Person to close it.';
        }
        await sleep(50);
      } while (agentTime(state) < deadline);
      return fail('TIMEOUT', 'The click did not open a file chooser.');
    } finally {
      this.choosers.delete(tabId);
      // With a dialog open the click can still come, and no chooser must open then.
      if (!state.dialog) {
        await this.broker.outsideRun(() => Promise.all(traps.map((trap) =>
          this.callFunction(tabId, trap, 'function() { this.stop(); }', [], { deadlineMs: 2_000 }).catch(() => undefined))));
      }
    }
  }

  async downloads(spaceId: number) {
    return (await this.broker.request<{ downloads: Download[] }>('downloads.list', { spaceId })).downloads;
  }

  async frames(tabId: number) {
    return (await this.read('tabs.frames', { tabId }))?.frames.map(({ frameId }) => ({ frameId })) ?? [];
  }

  async evaluateForTool(tabId: number, code: string, options: { frameId?: string; awaitPromise: boolean; deadlineMs?: number }) {
    const reply = await this.agentScript(tabId, code, options);
    if ('thrown' in reply) return { exceptionDetails: { text: 'Uncaught', exception: reply.thrown } };
    return reply.value ?? reply.unserializable ?? null;
  }

  pointerRef(target: ElementPointerTarget) {
    const known = [...this.pointers].find(([, other]) => other.tabId === target.tabId && other.frameId === target.frameId
      && other.loaderId === target.loaderId && other.backendNodeId === target.backendNodeId);
    if (known) return `@${known[0]}`;
    const ref = nextPointerRef++;
    this.pointers.set(ref, target);
    return `@${ref}`;
  }
  async pageState(tabId: number) {
    try {
      return await this.evaluate<{ url: string; title: string }>(tabId, '({url: location.href, title: document.title})');
    } catch (error) {
      // A blank tab has no page to run anything in.
      if (error instanceof ProtocolFailure && /tab is blank/.test(error.message)) return { url: 'about:blank', title: '' };
      throw error;
    }
  }
  screenshot(tabId: number, options: ScreenshotOptions, timeoutMs = 35_000) {
    return this.broker.request<Screenshot>('screenshot', { tabId, ...options }, timeoutMs);
  }
  async capabilities(tabId: number) {
    // As in Chrome, only the Space's Owner is told of a tab.
    await this.pageState(tabId);
    // There are no CDP domains to probe, and no input gate: the Shield alone holds the Person's input off.
    return { domains: {}, inputGate: false, unavailableTools: LEFT_OUT };
  }
  async pageEnvironment(tabId: number) {
    const [{ url }, view] = await Promise.all([
      this.pageState(tabId),
      this.evaluate<{ width: number; height: number; userAgent: string }>(tabId,
        '({width: innerWidth, height: innerHeight, userAgent: navigator.userAgent})')
        .catch(() => ({ width: 0, height: 0, userAgent: '' })),
    ]);
    const version = /\bFirefox\/(\d+)/.exec(view.userAgent)?.[1];
    return {
      page: { url, width: view.width, height: view.height },
      browser: `${this.broker.browser.name ?? 'Firefox'}${version ? ` ${version}` : ''}`,
    };
  }

  onRequestFinished(listener: (tabId: number, requestId: string) => void) {
    this.requestFinishedListeners.add(listener);
  }
  mask<T>(value: T) { return maskCredentials(value) as T; }
}
