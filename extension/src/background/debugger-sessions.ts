import { debuggerApi, debuggerAvailable, pendingTabUrl } from '#extension-platform';
import { shieldActive } from '../../../shared/control.ts';
import { isLocalUrl } from '../../../shared/local-url.ts';
import type { InputDocument, JsonObject } from '../../../shared/protocol.ts';
import type { ProtocolFailure } from '../../../shared/protocol-error.ts';
import { checkCdpPolicy } from './cdp-policy.ts';
import { inspectElementPointer } from './element-pointer.ts';
import { failure } from './failure.ts';
import type { Point } from './frame-input-routing.ts';
import { guardOnly, guardedFetch, localFailure, LocalFileGuard } from './local-file-guard.ts';
import { interruptible } from './space-queue.ts';
import type { Agent, SpaceRegistry, SpaceTab } from './spaces.ts';

interface Context {
  id: number;
  sessionId?: string;
}

type PreviewMethod = 'Page.getLayoutMetrics' | 'Runtime.evaluate' | 'Page.captureScreenshot';
export type PreviewCommand = <T>(method: PreviewMethod, params?: JsonObject) => Promise<T>;

type PanelListener = (source: chrome.debugger.DebuggerSession, method: string, params: JsonObject) => void;

interface ChildSession {
  ready: Promise<void>;
  targetId?: string;
  parent?: string;
  attachment: JsonObject;
  published?: boolean;
}

interface Session {
  tab: SpaceTab;
  owner?: Agent;
  panel?: PanelListener;
  controller: AbortController;
  attached: boolean;
  detachReason?: `${chrome.debugger.DetachReason}`;
  ready: Promise<void>;
  agentReady?: Promise<void>;
  children: Map<string, ChildSession>;
  contexts: Map<string, Context>;
  paused: Map<string | undefined, Map<string, 'request' | 'response' | 'auth'>>;
  restoringFetch: Set<string | undefined>;
  domainChanges: Map<string, { enabled: boolean; completed: Promise<unknown> }>;
  localDenials: Set<Promise<unknown>>;
  captures: Set<Promise<void>>;
}

const autoAttach = {
  autoAttach: true, waitForDebuggerOnStart: true, flatten: true,
  filter: [{ type: 'iframe', exclude: false }, { exclude: true }],
};

const panelDomains = {
  Network: { maxTotalBufferSize: 4 * 1024 * 1024, maxResourceBufferSize: 64 * 1024, maxPostDataSize: 64 * 1024 },
  Runtime: {},
  Log: {},
};

const domainProbes = {
  Accessibility: ['Accessibility.getFullAXTree', { depth: 0 }],
  Audits: ['Audits.enable', {}],
  CacheStorage: ['CacheStorage.requestCacheNames', {}],
  DOM: ['DOM.getDocument', { depth: 0 }],
  DOMSnapshot: ['DOMSnapshot.captureSnapshot', { computedStyles: [] }],
  DOMStorage: ['DOMStorage.enable', {}],
  Debugger: ['Debugger.enable', {}],
  Emulation: ['Emulation.canEmulate', {}],
  Fetch: ['Fetch.enable', guardOnly],
  HeapProfiler: ['HeapProfiler.enable', {}],
  IndexedDB: ['IndexedDB.enable', {}],
  Log: ['Log.enable', {}],
  Network: ['Network.canClearBrowserCookies', {}],
  Page: ['Page.getFrameTree', {}],
  Performance: ['Performance.getMetrics', {}],
  Profiler: ['Profiler.enable', {}],
  Runtime: ['Runtime.evaluate', { expression: 'true', returnByValue: true }],
  ServiceWorker: ['ServiceWorker.enable', {}],
  Storage: ['Storage.getUsageAndQuota', {}],
  Target: ['Target.getTargetInfo', {}],
  Tracing: ['Tracing.getCategories', {}],
} as const;

function target(tabId: number, sessionId?: string): chrome.debugger.DebuggerSession {
  return sessionId === undefined ? { tabId } : { tabId, sessionId };
}

export function protectedPage(url = '') {
  return /^(?:chrome|chrome-untrusted|chrome-search|chrome-extension|devtools|edge|brave|view-source):/i.test(url)
    || /^https:\/\/(?:chromewebstore\.google\.com|chrome\.google\.com\/webstore(?:\/|$))/i.test(url);
}

function chromeMessage(error: unknown) {
  if (!(error instanceof Error)) return 'Chrome rejected the command.';
  try {
    return (JSON.parse(error.message) as { message?: string }).message ?? error.message;
  } catch {
    return error.message;
  }
}

const foreignFrameRefusal = (error: unknown) => /URL of different extension/i.test(chromeMessage(error));

export class DebuggerSessions {
  readonly guard: LocalFileGuard;
  downloadListener?: (tab: SpaceTab, params: JsonObject) => void;
  private readonly sessions = new Map<number, Session>();
  private readonly detaching = new Map<number, Promise<void>>();
  private readonly previewing = new Map<number, Promise<void>>();
  private readonly previewTargets = new Map<number, SpaceTab>();
  private readonly dismissedPreviews = new WeakMap<SpaceTab, string>();

  private readonly registry: SpaceRegistry;

  constructor(registry: SpaceRegistry) {
    this.registry = registry;
    this.guard = new LocalFileGuard(registry, (tabId, reason) => this.detach(tabId, reason));
    if (!debuggerAvailable) return;
    debuggerApi().onDetach.addListener(({ tabId }, reason) => {
      if (tabId === undefined) return;
      const session = this.sessions.get(tabId);
      const tab = session?.tab ?? this.previewTargets.get(tabId);
      if (!tab) return;
      const { space } = tab;
      const commands = space.commands.signal;
      if (session) {
        session.attached = false;
        session.detachReason = reason;
        this.sessions.delete(tabId);
      }
      if (reason === 'canceled_by_user') {
        if (tab.info.url) this.dismissedPreviews.set(tab, tab.info.url);
        if (!space.closed && shieldActive(space.summary)) registry.personControl(space, { type: 'HUMAN_TAKEOVER' });
      }
      if (!session) return;
      session.controller.abort(commands.reason
        ?? failure('DEBUGGER_DETACHED', 'Chrome detached the debugger. Check the tab, then retry once.'));
      if (session.owner && !session.tab.local && !session.tab.blockedLocal) {
        registry.emit(session.tab.space, { type: 'debugger-detached', tabId, reason }, session.owner);
      }
    });
    debuggerApi().onEvent.addListener((source, method, params) => {
      if (source.tabId === undefined) return;
      const session = this.sessions.get(source.tabId);
      if (!session) return;
      this.onEvent(session, source, method, (params ?? {}) as JsonObject);
    });
  }

  async inspect(tab: SpaceTab, recover = false) {
    tab.lifetime.signal.throwIfAborted();
    const info = await chrome.tabs.get(tab.tabId).catch(() => {
      throw failure('TAB_CLOSED', `Tab ${tab.tabId} closed. Use browser_tabs to list the remaining tabs.`);
    });
    tab.lifetime.signal.throwIfAborted();
    if (info.windowId !== tab.space.windowId) throw failure('TAB_NOT_IN_SPACE', `Tab ${tab.tabId} moved out of its Space.`);
    this.guard.inspect(tab, info, recover);
    return info;
  }

  private async attach(tab: SpaceTab, signal: AbortSignal, panel = false, retryForeignFrame = true): Promise<Session> {
    const { tabId } = tab;
    const cleanup = this.detaching.get(tabId);
    if (cleanup) await cleanup;
    signal.throwIfAborted();
    const current = await this.inspect(tab, panel);
    const pending = this.previewing.get(tabId) ?? this.detaching.get(tabId);
    if (pending) {
      await interruptible(pending, signal);
      return this.attach(tab, signal, panel, retryForeignFrame);
    }
    signal.throwIfAborted();
    if (panel && (tab.local || tab.blockedLocal)) throw localFailure();
    if (protectedPage(current.url) || protectedPage(pendingTabUrl(current))) {
      throw failure('PROTECTED_PAGE', 'Chrome protects this page from the debugger. Navigate to a web page.');
    }
    if (panel && current.url && this.dismissedPreviews.get(tab) === current.url) {
      throw failure('DEBUGGER_DETACHED', 'The Person cancelled capture for this page.');
    }
    const owner = panel ? undefined : this.registry.owner(tab.space);
    if (!panel && !owner) throw failure('NOT_OWNER', 'This agent does not own the space. Use space_claim first.');
    let session = this.sessions.get(tabId);
    if (!session) {
      const pending: Session = {
        tab, owner, controller: new AbortController(), attached: false, ready: Promise.resolve(),
        children: new Map(), contexts: new Map(), paused: new Map(), restoringFetch: new Set(),
        domainChanges: new Map(), localDenials: new Set(), captures: new Set(),
      };
      this.sessions.set(tabId, pending);
      pending.ready = this.initialize(pending);
      session = pending;
    }
    try {
      await interruptible(session.ready, session.controller.signal);
    } catch (error) {
      signal.throwIfAborted();
      // Chrome can close the debugger if an extension frame starts navigation
      // just before the overlay removes it. Retry only initialization, before
      // sending any Agent command, and only after Chrome's detach notification.
      const refused = foreignFrameRefusal(error);
      if (retryForeignFrame && (refused || session.detachReason === 'target_closed')) {
        let removed = refused || performance.now() - (tab.foreignFrameRemovedAt ?? -Infinity) < 1_000;
        if (!removed) {
          // The renderer's cleanup message can arrive after Chrome reports the detach.
          const wait = AbortSignal.any([signal, AbortSignal.timeout(250)]);
          removed = await new Promise<boolean>((resolve) => {
            tab.foreignFrames.addEventListener('removed', () => resolve(true), { once: true, signal: wait });
            wait.addEventListener('abort', () => resolve(false), { once: true });
          });
          signal.throwIfAborted();
        }
        if (removed) return this.attach(tab, signal, panel, false);
      }
      throw error;
    }
    signal.throwIfAborted();
    session.controller.signal.throwIfAborted();
    if (owner && !session.owner) {
      session.owner = owner;
      session.agentReady = this.promotePanelSession(session, owner);
    }
    if (owner && session.agentReady) await interruptible(session.agentReady, session.controller.signal);
    signal.throwIfAborted();
    return session;
  }

  private async promotePanelSession(session: Session, owner: Agent) {
    try {
      await Promise.all([
        this.send(session, 'Fetch.enable', guardOnly),
        this.send(session, 'Emulation.setFocusEmulationEnabled', { enabled: true }),
        ...[...session.children].map(async ([id, child]) => {
          await child.ready;
          if (session.children.get(id) === child) await this.send(session, 'Fetch.enable', guardOnly, id);
        }),
      ]);
      await this.inspect(session.tab);
      this.registry.emit(session.tab.space, { type: 'debugger-attached', tabId: session.tab.tabId }, owner);
      for (const child of session.children.values()) this.publishChild(session, child);
    } catch (error) {
      session.controller.signal.throwIfAborted();
      session.tab.localDocument.signal.throwIfAborted();
      const reason = failure('DEBUGGER_ATTACH_FAILED', `Could not prepare the debugger. ${chromeMessage(error)}`);
      void this.detach(session.tab.tabId, reason);
      throw reason;
    }
  }

  async observePanel(tab: SpaceTab, listener: PanelListener, signal: AbortSignal) {
    // The panel and the Agent share Chrome's attachment but subscribe to events separately.
    const session = await this.attach(tab, tab.lifetime.signal, true);
    const release = () => {
      if (session.panel === listener) session.panel = undefined;
      if (session.panel || this.sessions.get(tab.tabId) !== session) return;
      if (!session.owner) {
        void this.detach(tab.tabId, failure('DEBUGGER_DETACHED', 'The panel closed.'));
        return;
      }
      for (const child of [undefined, ...session.children.keys()]) {
        for (const domain of Object.keys(panelDomains)) {
          if (session.domainChanges.get(child ? `${child}:${domain}` : domain)?.enabled) continue;
          void debuggerApi().sendCommand(target(tab.tabId, child), `${domain}.disable`).catch(() => undefined);
        }
      }
    };
    if (signal.aborted) {
      // Another panel may have started watching while this attachment was opening.
      if (!session.owner) queueMicrotask(release);
      signal.throwIfAborted();
    }
    session.controller.signal.throwIfAborted();
    session.panel = listener;
    signal.addEventListener('abort', release, { once: true, signal: session.controller.signal });
    const enable = [this.enablePanelDomains(session), ...[...session.children].map(async ([id, child]) => {
      await child.ready;
      await this.enablePanelDomains(session, id);
    })];
    await Promise.allSettled(enable);
    session.controller.signal.throwIfAborted();
    signal.throwIfAborted();
    return session.controller.signal;
  }

  private async enablePanelDomains(session: Session, sessionId?: string) {
    if (!session.panel || session.controller.signal.aborted || session.tab.localDocument.signal.aborted) return;
    await Promise.allSettled(Object.entries(panelDomains).flatMap(([domain, params]) =>
      session.domainChanges.get(sessionId ? `${sessionId}:${domain}` : domain)?.enabled ? [] :
        [debuggerApi().sendCommand(target(session.tab.tabId, sessionId), `${domain}.enable`, params)]));
  }

  async withPreview<T>(tab: SpaceTab, signal: AbortSignal, capture: (command: PreviewCommand) => Promise<T>) {
    const { tabId } = tab;
    let pending: Promise<void> | undefined;
    while ((pending = this.previewing.get(tabId))) await interruptible(pending, signal);
    signal.throwIfAborted();
    const { promise, resolve } = Promise.withResolvers<void>();
    this.previewing.set(tabId, promise);
    const destination = target(tabId);
    let attached = false;
    try {
      const cleanup = this.detaching.get(tabId);
      if (cleanup) await interruptible(cleanup, signal);
      signal.throwIfAborted();
      const current = await this.inspect(tab);
      signal.throwIfAborted();
      if (protectedPage(current.url) || protectedPage(pendingTabUrl(current))) {
        throw failure('PROTECTED_PAGE', 'Chrome protects this page from the debugger.');
      }
      if (current.url && this.dismissedPreviews.get(tab) === current.url) {
        throw failure('DEBUGGER_DETACHED', 'The Person cancelled preview capture for this page.');
      }
      const session = this.sessions.get(tabId);
      if (session) await interruptible(session.ready, signal);
      else {
        // Preview-only attachments skip Agent initialization and are released after the image.
        this.previewTargets.set(tabId, tab);
        await this.attachDebugger(tabId, signal);
        attached = true;
      }
      const command: PreviewCommand = <Result>(method: PreviewMethod, params?: JsonObject) => {
        signal.throwIfAborted();
        const result = session ? this.send<Result>(session, method, params)
          : debuggerApi().sendCommand(destination, method, params) as Promise<Result>;
        return interruptible(result, signal);
      };
      return await capture(command);
    } finally {
      this.previewTargets.delete(tabId);
      if (attached) await debuggerApi().detach(destination).catch(() => undefined);
      this.previewing.delete(tabId);
      resolve();
    }
  }

  /**
   * Chrome refuses both attach and detach while another extension's frame is on the page. The overlay removes
   * such frames, so try again for a short time. A refused detach also leaves this extension's own attachment
   * behind, which would block the tab from then on; the callers never overlap, so it is safe to release it.
   */
  private async attachDebugger(tabId: number, signal: AbortSignal) {
    const deadline = performance.now() + 2_000;
    for (;;) {
      signal.throwIfAborted();
      try {
        return await debuggerApi().attach(target(tabId), '1.3');
      } catch (error) {
        const leftover = /already attached/i.test(chromeMessage(error));
        if (performance.now() > deadline || (!leftover && !foreignFrameRefusal(error))) throw error;
        if (leftover) await debuggerApi().detach(target(tabId)).catch(() => undefined);
        await interruptible(new Promise<void>((resolve) => setTimeout(resolve, 50)), signal);
      }
    }
  }

  /** Tries again for a short time while another extension's frame makes Chrome refuse. */
  private async detachDebugger(tabId: number) {
    const deadline = performance.now() + 2_000;
    for (;;) {
      try {
        return await debuggerApi().detach(target(tabId));
      } catch (error) {
        if (performance.now() > deadline || !foreignFrameRefusal(error)) return;
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
      }
    }
  }

  private async initialize(session: Session) {
    const { tabId } = session.tab;
    try {
      await this.attachDebugger(tabId, session.controller.signal);
      session.attached = true;
      session.controller.signal.throwIfAborted();
      if (session.owner) await this.send(session, 'Fetch.enable', guardOnly);
      // Chrome hides the page of a covered window: no frames and stalled input. A Space opens behind the
      // Person's window, so its page must stay live without taking the focus.
      if (session.owner) await this.send(session, 'Emulation.setFocusEmulationEnabled', { enabled: true });
      await this.send(session, 'Page.enable');
      await this.send(session, 'Target.setAutoAttach', autoAttach);
      await this.inspect(session.tab, !session.owner);
      if (session.owner) this.registry.emit(session.tab.space, { type: 'debugger-attached', tabId }, session.owner);
    } catch (error) {
      if (session.attached && /detached while handling command/i.test(chromeMessage(error))) {
        // The command can fail before onDetach is dispatched.
        await interruptible(new Promise<void>((resolve) => setTimeout(resolve, 250)), session.controller.signal)
          .catch(() => undefined);
      }
      if (session.controller.signal.aborted) throw session.controller.signal.reason;
      session.tab.localDocument.signal.throwIfAborted();
      const reason = failure('DEBUGGER_ATTACH_FAILED', `Could not attach the debugger. ${chromeMessage(error)}`);
      // Cleanup must run after this initialization promise settles.
      void this.detach(tabId, reason);
      throw reason;
    }
  }

  async connectionLost() {
    const reason = failure('EXTENSION_NOT_CONNECTED', 'The Broker disconnected.');
    await Promise.allSettled([
      ...this.detaching.values(),
      ...[...this.sessions].flatMap(([tabId, session]) => session.owner ? [this.detach(tabId, reason)] : []),
    ]);
  }

  static async detachStale() {
    if (!debuggerAvailable) return;
    const targets = await debuggerApi().getTargets();
    await Promise.allSettled(targets.flatMap(({ tabId, attached }) =>
      attached && tabId !== undefined ? [debuggerApi().detach({ tabId })] : []));
  }

  detach(tabId: number, reason: ProtocolFailure) {
    const existing = this.detaching.get(tabId);
    if (existing) return existing;
    const session = this.sessions.get(tabId);
    if (!session) return Promise.resolve();
    if (!session.owner && (reason.code === 'USER_IN_CONTROL' || reason.code === 'STOPPED' || reason.code === 'NOT_OWNER')) {
      return Promise.resolve();
    }
    this.sessions.delete(tabId);
    session.controller.abort(reason);
    const cleanup = session.ready.catch(() => undefined).then(async () => {
      // A capture can restore the view size it started with. Let Chrome finish it before detach resets emulation.
      await Promise.all([
        ...session.localDenials,
        interruptible(Promise.all(session.captures), AbortSignal.timeout(5_000)).catch(() => undefined),
      ]);
      if (session.attached) await this.detachDebugger(tabId);
    }).finally(() => {
      this.detaching.delete(tabId);
      if (session.owner && reason.code !== 'LOCAL_FILE' && !session.tab.local &&
          !session.tab.blockedLocal && !session.tab.lifetime.signal.aborted) {
        this.registry.emit(session.tab.space, { type: 'debugger-detached', tabId, reason: reason.message }, session.owner);
      }
    });
    this.detaching.set(tabId, cleanup);
    return cleanup;
  }

  private send<T = unknown>(session: Session, method: string, params?: object, sessionId?: string): Promise<T> {
    session.controller.signal.throwIfAborted();
    session.tab.localDocument.signal.throwIfAborted();
    const destination = target(session.tab.tabId, sessionId);
    const toggle = /^(\w+)\.(enable|disable)$/.exec(method);
    const keepForPanel = session.panel && toggle?.[2] === 'disable' && Object.hasOwn(panelDomains, toggle[1]);
    const response = (keepForPanel ? Promise.resolve({}) : debuggerApi().sendCommand(destination, method, params)) as Promise<T>;
    if (method === 'Page.captureScreenshot') {
      const capture = response.then(() => undefined, () => undefined).finally(() => session.captures.delete(capture));
      session.captures.add(capture);
    }
    if (!toggle) return interruptible(response, session.controller.signal);
    const [, domain, action] = toggle;
    const key = sessionId ? `${sessionId}:${domain}` : domain;
    const previous = session.domainChanges.get(key);
    const change = { enabled: action === 'enable', completed: response };
    session.domainChanges.set(key, change);
    const tracked = response.catch((error: unknown) => {
      if (session.domainChanges.get(key) === change) {
        if (previous) session.domainChanges.set(key, previous);
        else session.domainChanges.delete(key);
      }
      throw error;
    });
    return interruptible(tracked, session.controller.signal);
  }

  private onEvent(session: Session, source: chrome.debugger.DebuggerSession, method: string, params: JsonObject) {
    const { tabId, space } = session.tab;
    const sessionId = source.sessionId;
    if (method === 'Fetch.requestPaused' && isLocalUrl((params.request as JsonObject | undefined)?.url)) {
      const deny = () => {
        const denial = debuggerApi().sendCommand(source, 'Fetch.failRequest', {
          requestId: params.requestId, errorReason: 'BlockedByClient',
        }).catch(() => undefined).finally(() => session.localDenials.delete(denial));
        session.localDenials.add(denial);
        return denial;
      };
      if (params.resourceType === 'Document' && !sessionId) this.guard.mark(tabId, deny);
      else void deny();
      return;
    }
    if (!this.guard.inspectEvent(tabId, method, params, sessionId !== undefined)) return;
    session.panel?.(source, method, params);
    if ((method === 'Fetch.requestPaused' || method === 'Fetch.authRequired') && typeof params.requestId === 'string') {
      const stage = method === 'Fetch.authRequired' ? 'auth'
        : params.responseStatusCode !== undefined || params.responseErrorReason !== undefined ? 'response' : 'request';
      if (session.restoringFetch.has(sessionId)) {
        void this.continuePaused(session, sessionId, params.requestId, stage);
        return;
      }
      let paused = session.paused.get(sessionId);
      if (!paused) {
        paused = new Map();
        session.paused.set(sessionId, paused);
      }
      paused.set(params.requestId, stage);
    }
    if (method === 'Page.downloadWillBegin') {
      session.tab.downloadStartedAt = performance.now();
      this.downloadListener?.(session.tab, params);
    }
    if (method === 'Runtime.executionContextCreated') {
      const context = params.context as { id?: number; auxData?: { frameId?: string; isDefault?: boolean } } | undefined;
      if (context?.id !== undefined && context.auxData?.isDefault && context.auxData.frameId) {
        session.contexts.set(context.auxData.frameId, { id: context.id, sessionId });
      }
    } else if (method === 'Runtime.executionContextsCleared' || method === 'Runtime.executionContextDestroyed') {
      for (const [frame, context] of session.contexts) {
        if (context.sessionId === sessionId && (method === 'Runtime.executionContextsCleared'
            || context.id === params.executionContextId)) session.contexts.delete(frame);
      }
    }
    if (method === 'Target.attachedToTarget') {
      const child = params.sessionId;
      const info = params.targetInfo as JsonObject | undefined;
      if (typeof child !== 'string' || info?.type !== 'iframe') return;
      const ready = this.initializeChild(session, child);
      const attachment = { ready, targetId: typeof info.targetId === 'string' ? info.targetId : undefined,
        parent: sessionId, attachment: params };
      session.children.set(child, attachment);
      this.publishChild(session, attachment);
      void ready.then(() => this.enablePanelDomains(session, child), () => {
        session.children.delete(child);
        if (!session.controller.signal.aborted) {
          void this.send(session, 'Target.detachFromTarget', { sessionId: child }, sessionId).catch(() => undefined);
        }
      });
      return;
    }
    if (method === 'Target.detachedFromTarget' && typeof params.sessionId === 'string') {
      session.children.delete(params.sessionId);
      session.paused.delete(params.sessionId);
      for (const key of session.domainChanges.keys()) {
        if (key.startsWith(`${params.sessionId}:`)) session.domainChanges.delete(key);
      }
    }
    if (method === 'Target.targetInfoChanged') {
      const id = (params.targetInfo as JsonObject | undefined)?.targetId;
      if (![...session.children.values()].some(({ targetId }) => targetId !== undefined && targetId === id)) return;
    } else if (method.startsWith('Target.') && method !== 'Target.detachedFromTarget') return;
    if (!session.owner) return;
    const domain = method.split('.', 1)[0];
    if (session.panel && Object.hasOwn(panelDomains, domain)
        && !session.domainChanges.get(sessionId ? `${sessionId}:${domain}` : domain)?.enabled) return;
    this.registry.emit(space, { type: 'cdp', tabId, sessionId, method, params }, session.owner);
  }

  private publishChild(session: Session, child: ChildSession) {
    // The Agent clears its frame map on debugger-attached, before child announcements.
    void Promise.all([session.ready, child.ready]).then(async () => {
      await session.agentReady;
      if (!session.owner || child.published || session.controller.signal.aborted || session.tab.local ||
          session.children.get(String(child.attachment.sessionId)) !== child) return;
      child.published = true;
      this.registry.emit(session.tab.space, {
        type: 'cdp', tabId: session.tab.tabId, sessionId: child.parent, method: 'Target.attachedToTarget', params: child.attachment,
      }, session.owner);
    }).catch(() => undefined);
  }

  private async initializeChild(session: Session, child: string) {
    if (session.owner) await this.send(session, 'Fetch.enable', guardOnly, child);
    await this.send(session, 'Page.enable', {}, child);
    await this.send(session, 'Target.setAutoAttach', autoAttach, child);
    await this.send(session, 'Runtime.runIfWaitingForDebugger', {}, child);
  }

  async command(tab: SpaceTab, method: string, params: JsonObject, options: {
    sessionId?: string; frameId?: string; evaluate?: boolean; signal: AbortSignal;
  }) {
    const { frameId, signal } = options;
    let { sessionId } = options;
    const first = await this.inspect(tab);
    checkCdpPolicy(method, params, first.url ?? '');
    if (method.startsWith('Target.') && (params.targetId !== undefined || method === 'Target.setDiscoverTargets'
      || method === 'Target.autoAttachRelated' || method === 'Target.detachFromTarget')) {
      throw failure('CDP_METHOD_DENIED', `${method} is not allowed: target access is limited to this tab’s guarded sessions.`);
    }
    if (isLocalUrl(params.url) && method === 'Fetch.continueRequest') {
      throw failure('BAD_REQUEST', 'Use an HTTP URL when continuing a request.');
    }
    const session = await this.attach(tab, signal);
    try {
      if (frameId !== undefined) {
        await this.enableContexts(session);
        const context = session.contexts.get(frameId);
        if (!context) throw failure('BAD_REQUEST', 'Frame not found. Use Page.getFrameTree to check frame ids.');
        sessionId = context.sessionId;
        params = { ...params, contextId: context.id };
      }
      if (sessionId !== undefined) {
        const child = session.children.get(sessionId);
        if (!child) throw failure('BAD_REQUEST', 'The CDP session is not attached to this tab.');
        await child.ready;
      }
      const current = await this.inspect(tab);
      signal.throwIfAborted();
      const checked = checkCdpPolicy(method, params, current.url ?? '');
      let result: unknown;
      if (options.evaluate) result = await this.evaluate(session, checked, signal, sessionId);
      else if (method === 'Fetch.disable') result = await this.restoreFetch(session, sessionId);
      else {
        const sent = method === 'Fetch.enable' ? guardedFetch(checked)
          : method === 'Target.setAutoAttach' ? autoAttach : checked;
        result = await this.send(session, method, sent, sessionId);
        if (/^Fetch\.(continueRequest|continueWithAuth|continueResponse|fulfillRequest|failRequest)$/.test(method)
            && typeof checked.requestId === 'string') {
          session.paused.get(sessionId)?.delete(checked.requestId);
        }
      }
      await this.inspect(tab);
      signal.throwIfAborted();
      session.controller.signal.throwIfAborted();
      if (method === 'Page.getNavigationHistory' && result && typeof result === 'object' && 'entries' in result
          && Array.isArray(result.entries)) {
        return { ...result, entries: result.entries.map((entry: JsonObject) => {
          if (!isLocalUrl(entry.url) && !isLocalUrl(entry.userTypedURL)) return entry;
          const { title: _title, url: _url, userTypedURL: _typedUrl, ...safe } = entry;
          return safe;
        }) };
      }
      // The frame can have moved to another process, and an object of the one means something else in the other.
      return frameId === undefined ? result ?? {} : { ...result as JsonObject, frameSession: sessionId ?? null };
    } catch (error) {
      signal.throwIfAborted();
      this.rethrow(session, error);
    }
  }

  /**
   * Internal commands of the input gate; the CDP policy does not apply because only the extension sends them.
   * `sending` is called right before the command goes out, after any wait for the debugger, and can still refuse it.
   */
  async gate<T = unknown>(tab: SpaceTab, method: string, params: JsonObject, signal: AbortSignal, sessionId?: string, sending?: () => void) {
    const session = await interruptible(this.attach(tab, signal), signal);
    try {
      signal.throwIfAborted();
      sending?.();
      // Chrome answers an input only after the page took it, which a page that hangs never does.
      return await interruptible(this.send<T>(session, method, params, sessionId), signal);
    } catch (error) {
      signal.throwIfAborted();
      this.rethrow(session, error);
    }
  }

  async pickElement(tab: SpaceTab, point: Point, signal: AbortSignal) {
    const session = await interruptible(this.attach(tab, signal, true), signal);
    return inspectElementPointer(tab.tabId, point, async <T>(method: string, params: JsonObject, sessionId?: string) => {
      const commandSignal = method === 'Runtime.releaseObjectGroup' ? AbortSignal.timeout(500) : signal;
      commandSignal.throwIfAborted();
      const child = sessionId ? session.children.get(sessionId) : undefined;
      if (child) await interruptible(child.ready, commandSignal);
      commandSignal.throwIfAborted();
      return interruptible(this.send<T>(session, method, params, sessionId), commandSignal);
    }, (frameId) => [...session.children].find(([, child]) => child.targetId === frameId)?.[0]);
  }

  /** Whether each document is still the one in its frame. */
  async hold(tab: SpaceTab, documents: InputDocument[], signal: AbortSignal) {
    interface Tree { frame: { id: string; loaderId: string }; childFrames?: Tree[] }
    const present = async ({ sessionId, frameId, loaderId }: InputDocument) => {
      // The session of a cross-site frame ends with the frame.
      const ended = () => sessionId !== undefined && !this.sessions.get(tab.tabId)?.children.has(sessionId);
      if (ended()) return false;
      try {
        const { frameTree } = await this.gate<{ frameTree: Tree }>(tab, 'Page.getFrameTree', {}, signal, sessionId);
        const holds = ({ frame, childFrames = [] }: Tree): boolean =>
          (frame.id === frameId ? frame.loaderId === loaderId : childFrames.some(holds));
        return holds(frameTree);
      } catch (error) {
        signal.throwIfAborted();
        if (ended()) return false;
        throw error;
      }
    };
    return (await Promise.all(documents.map(present))).every(Boolean);
  }

  /** Stands for the tab's debugger attachment; another attachment gives another value. */
  attachment(tab: SpaceTab): object | undefined {
    const session = this.sessions.get(tab.tabId);
    return session?.tab === tab ? session.controller : undefined;
  }

  /** Whether another process draws a part of the page. Chrome chooses who gets a mouse event there by what was painted last. */
  hasCrossSiteFrames(tab: SpaceTab) {
    const session = this.sessions.get(tab.tabId);
    return session?.tab === tab && session.children.size > 0;
  }

  /** Undoes a gate change after an action. A detach undoes it too, so this never uses another attachment. */
  async undoGate(tab: SpaceTab, attachment: object | undefined, method: string, params: JsonObject, signal: AbortSignal) {
    const session = this.sessions.get(tab.tabId);
    if (!session || session.controller !== attachment) return;
    await interruptible(session.ready, signal);
    await interruptible(this.send(session, method, params), signal);
  }

  private async continuePaused(session: Session, sessionId: string | undefined, requestId: string, stage: 'request' | 'response' | 'auth') {
    if (session.controller.signal.aborted) return;
    const method = stage === 'auth' ? 'Fetch.continueWithAuth'
      : stage === 'response' ? 'Fetch.continueResponse' : 'Fetch.continueRequest';
    const params = stage === 'auth' ? { requestId, authChallengeResponse: { response: 'Default' } } : { requestId };
    await this.send(session, method, params, sessionId).catch(() => undefined);
  }

  private async restoreFetch(session: Session, sessionId?: string) {
    session.restoringFetch.add(sessionId);
    const paused = session.paused.get(sessionId);
    session.paused.delete(sessionId);
    try {
      await Promise.all(Array.from(paused ?? [], ([id, stage]) => this.continuePaused(session, sessionId, id, stage)));
      return await this.send(session, 'Fetch.enable', guardOnly, sessionId);
    } finally {
      session.restoringFetch.delete(sessionId);
    }
  }

  private async evaluate(session: Session, params: Record<string, unknown>, signal: AbortSignal, sessionId?: string) {
    const objectGroup = crypto.randomUUID();
    try {
      const response = await this.send<{
        result?: { objectId?: string; subtype?: string }; exceptionDetails?: unknown;
      }>(session, 'Runtime.evaluate', {
        ...params, objectGroup, returnByValue: false, replMode: true, awaitPromise: false,
      }, sessionId);
      signal.throwIfAborted();
      if (response.exceptionDetails || !response.result?.objectId) return response;
      const { objectId, subtype } = response.result;
      if (subtype === 'promise' && params.awaitPromise !== false) {
        return await interruptible(this.send(session, 'Runtime.awaitPromise', {
          promiseObjectId: objectId, returnByValue: true,
        }, sessionId), signal);
      }
      return await this.send(session, 'Runtime.callFunctionOn', {
        objectId, functionDeclaration: 'function () { return this; }', returnByValue: true,
      }, sessionId);
    } finally {
      if (!session.controller.signal.aborted) {
        void this.send(session, 'Runtime.releaseObjectGroup', { objectGroup }, sessionId).catch(() => undefined);
      }
    }
  }

  private async enableContexts(session: Session) {
    await this.send(session, 'Runtime.enable');
    await Promise.all([...session.children].map(async ([child, { ready }]) => {
      await ready;
      await this.send(session, 'Runtime.enable', {}, child);
    }));
  }

  private rethrow(session: Session, error: unknown): never {
    session.controller.signal.throwIfAborted();
    session.tab.lifetime.signal.throwIfAborted();
    if (error && typeof error === 'object' && 'code' in error) throw error;
    const message = chromeMessage(error);
    if (/debugger is not attached|detached while handling command|target closed|session (?:with given id )?(?:not found|closed)/i.test(message)) {
      const reason = failure('DEBUGGER_DETACHED', 'Chrome detached the debugger. Check the tab, then retry once.');
      // A detach issued by this extension can leave no onDetach notification.
      if (/debugger is not attached/i.test(message) && this.sessions.get(session.tab.tabId) === session) {
        session.attached = false;
        void this.detach(session.tab.tabId, reason);
      }
      throw reason;
    }
    throw failure('CDP_ERROR', message);
  }

  async capabilities(tab: SpaceTab, signal: AbortSignal) {
    const session = await this.attach(tab, signal);
    signal.throwIfAborted();
    const domains = Object.fromEntries(await Promise.all(Object.entries(domainProbes).map(async ([domain, [method, params]]) => {
      try {
        const enables = method.endsWith('.enable');
        const current = session.domainChanges.get(domain);
        if (enables && current?.enabled) {
          await interruptible(current.completed, session.controller.signal);
          return [domain, true];
        }
        const url = tab.info.url;
        const args = domain === 'Storage' && url ? { origin: new URL(url).origin }
          : domain === 'CacheStorage' && url ? { securityOrigin: new URL(url).origin } : params;
        signal.throwIfAborted();
        const probe = this.send(session, method, args);
        const change = session.domainChanges.get(domain);
        await probe;
        // A command can change the domain after the probe's queue deadline.
        if (enables && session.domainChanges.get(domain) === change) {
          await this.send(session, `${domain}.disable`).catch(() => undefined);
        }
        return [domain, true];
      } catch {
        session.controller.signal.throwIfAborted();
        return [domain, false];
      }
    })));
    await this.inspect(tab);
    signal.throwIfAborted();
    session.controller.signal.throwIfAborted();
    return { domains };
  }
}
