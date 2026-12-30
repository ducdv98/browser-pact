import { statSync } from 'node:fs';
import { matchRule } from '../mcp/emulation-settings.ts';
import type { Emulation, InterceptRule } from '../mcp/emulation-settings.ts';
import { ProtocolFailure } from '../shared/protocol-error.ts';
import type { BrokerToExtension, FirefoxDownload, FirefoxPageEvent, JsonObject } from '../shared/protocol.ts';
import { AGENT_SANDBOX } from '../shared/firefox-commands.ts';
import { HALT_SCRIPTS } from './firefox-agent-script.ts';

type Command = <Result = unknown>(method: string, params: object) => Promise<Result>;
type Settings = { emulation: Emulation | null; rules: InterceptRule[] };
type Context = { context: string; children?: Context[] | null };
type Header = { name: string; value: { type: string; value: string } };

const EVENTS = ['network.beforeRequestSent', 'network.responseStarted', 'network.responseCompleted', 'network.fetchError',
  'log.entryAdded', 'browsingContext.contextCreated', 'input.fileDialogOpened'];
/** What has to be heard of every tab: a popup or a dialog comes before anyone asks about its tab. */
const SESSION_EVENTS = ['browsingContext.userPromptOpened', 'browsingContext.userPromptClosed',
  'browsingContext.downloadWillBegin', 'browsingContext.downloadEnd', 'browsingContext.contextCreated',
  'browsingContext.contextDestroyed', 'browsingContext.load'];
/** The most that Firefox keeps of one body, and the most of a request's body that goes to the Agent unasked. */
const BODY_BYTES = 2_000_000;
const POST_DATA_BYTES = 65_536;
const TEXT_LENGTH = 100_000;
const REMEMBERED_REQUESTS = 2_000;

interface Watch {
  context: string;
  tabId: number;
  agentKey: string;
  /** The tab's own context and those of its frames. */
  frames: Set<string>;
  /** The frames in which scripts of the Agent have run, and may have left something running. */
  scripted: Set<string>;
  requests: Set<string>;
  /** Requests that have not ended, by the context that made each. */
  pending: Map<string, string>;
  /** Frames that are gone, with those that were made under them afterwards. */
  gone: Set<string>;
  rules: InterceptRule[];
  /** The rules from before a change that Firefox has not taken yet. They still answer, and first. */
  replaced: InterceptRule[];
  emulation: Emulation | null;
  emulated: boolean;
  lifted: boolean;
  /** When this watch began. Nothing from before it reaches the Agent. */
  since: number;
  intercept?: string;
  subscription?: string;
  collector?: string;
  /** Keeps what is delivered in the order it happened. */
  outbox: Promise<unknown>;
}

/** Takes away the trap that an upload sets for a file chooser, so that the Person's choosers open. */
const STOP_CHOOSER_TRAP = "() => { globalThis[Symbol.for('browser-pact.chooser')]?.stop(); }";

const headers = (list: Header[] = []) => {
  const result: Record<string, string> = {};
  for (const { name, value } of list) {
    const text = value.type === 'base64' ? Buffer.from(value.value, 'base64').toString('latin1') : value.value;
    result[name] = name in result ? `${result[name]}\n${text}` : text;
  }
  return result;
};

/** Firefox names requests by their destination, and script requests by what started them. */
function resourceType(destination: string, initiator: string | null, navigation: boolean) {
  if (navigation || /^(?:document|i?frame)$/.test(destination)) return 'Document';
  if (destination === 'style') return 'Stylesheet';
  if (destination === 'script' || destination.endsWith('worker')) return 'Script';
  if (destination === 'image') return 'Image';
  if (destination === 'font') return 'Font';
  if (destination === 'audio' || destination === 'video') return 'Media';
  if (destination === 'manifest') return 'Manifest';
  if (initiator === 'fetch') return 'Fetch';
  if (initiator === 'xmlhttprequest') return 'XHR';
  if (initiator === 'beacon') return 'Ping';
  return 'Other';
}

function emulationCommands(context: string, emulation: Emulation | null): [string, object][] {
  const { width, height, deviceScaleFactor, userAgent, colorScheme, offline } = emulation ?? {};
  const contexts = [context];
  return [
    ['browsingContext.setViewport', {
      context, viewport: width !== undefined && height !== undefined ? { width, height } : null,
      devicePixelRatio: deviceScaleFactor ?? null,
    }],
    ['emulation.setUserAgentOverride', { contexts, userAgent: userAgent || null }],
    ['emulation.setMediaFeaturesOverride', { contexts, features: colorScheme ? { 'prefers-color-scheme': colorScheme } : null }],
    ['emulation.setNetworkConditions', { contexts, networkConditions: offline ? { type: 'offline' } : null }],
  ];
}

/**
 * The network, console, interception and emulation of the tabs that the extension says an Agent may work on. Nothing
 * of another tab reaches an Agent, and every request that Firefox pauses is answered or let go at once.
 */
export function createFirefoxObserver({ command, deliver, notify = () => {} }: {
  command: Command;
  deliver(agentKey: string, event: FirefoxPageEvent): void;
  /** Tells the extension. */
  notify?(message: BrokerToExtension): void;
}) {
  const watches = new Map<string, Watch>();
  /** What Firefox changes for one context, one change after the other, also over a lift and a new watch. */
  const turns = new Map<string, Promise<unknown>>();

  /** The JavaScript dialogs that are open, by the context that shows each. */
  const prompts = new Map<string, JsonObject>();
  /** Tabs that a watched tab opened, which nobody has asked about yet. */
  const popups = new Map<string, Watch>();
  /** Downloads that an Agent's tab started, until Firefox says how each ended. */
  const downloads = new Set<string>();
  let listening: Promise<unknown> | undefined;
  /** Contexts whose button stays down until a dialog that holds up their input is closed. */
  const toRelease = new Set<string>();

  function inTurn<T>(context: string, work: () => Promise<T>): Promise<T> {
    const done = (turns.get(context) ?? Promise.resolve()).then(work);
    turns.set(context, done.catch(() => undefined));
    return done;
  }

  const send = (watch: Watch, method: FirefoxPageEvent['method'], params: () => JsonObject | Promise<JsonObject>) => {
    watch.outbox = watch.outbox.then(async () => {
      const value = await params();
      if (!watch.lifted) deliver(watch.agentKey, { type: 'firefox-page', tabId: watch.tabId, method, params: value });
    }).catch(() => undefined);
  };

  const frameWatch = (context: unknown) => typeof context === 'string'
    ? watches.get(context) ?? [...watches.values()].find((watch) => watch.frames.has(context)) : undefined;

  /** The dialog that is open in a context or a frame of it. */
  function prompted(context: string) {
    const frames = frameWatch(context)?.frames ?? [];
    return prompts.get(context) ?? [...prompts].find(([frame]) => [...frames].includes(frame))?.[1];
  }

  async function release(context: string) {
    if (prompted(context)) toRelease.add(context);
    else await command('input.releaseActions', { context }).catch(() => undefined);
  }

  /** Has Firefox report a tab's events and keep its bodies. Does what is still missing of that. */
  async function collect(entry: Watch) {
    listening ??= command('session.subscribe', { events: SESSION_EVENTS }).catch((error: unknown) => {
      listening = undefined;
      throw error;
    });
    await listening;
    const contexts = [entry.context];
    entry.subscription ??= (await command<{ subscription: string }>('session.subscribe', { events: EVENTS, contexts })).subscription;
    if (entry.collector) return;
    ({ collector: entry.collector } = await command<{ collector: string }>('network.addDataCollector',
      { dataTypes: ['request', 'response'], maxEncodedDataSize: BODY_BYTES, contexts }));
    const add = (nodes: Context[]) => nodes.forEach((node) => { entry.frames.add(node.context); add(node.children ?? []); });
    add((await command<{ contexts: Context[] }>('browsingContext.getTree', { root: entry.context })).contexts);
  }

  function watch({ context, tabId, agentKey }: { context: string; tabId: number; agentKey: string }) {
    const current = watches.get(context);
    if (current?.agentKey === agentKey) {
      void inTurn(context, () => collect(current)).catch(() => undefined);
      return;
    }
    if (current) lift(context);
    const entry: Watch = {
      context, tabId, agentKey, frames: new Set([context]), scripted: new Set(), requests: new Set(), pending: new Map(), gone: new Set(), rules: [], replaced: [],
      emulation: null, emulated: false, lifted: false, since: Date.now(), outbox: Promise.resolve(),
    };
    watches.set(context, entry);
    void inTurn(context, async () => {
      await collect(entry);
      // A dialog that was open before the Agent drove the tab.
      for (const [frame, prompt] of prompts) if (entry.frames.has(frame)) dialog(entry, prompt);
    }).catch(() => undefined);
  }

  /** The Agent hears of a dialog before the extension does, which then ends the input that waits for it. */
  function dialog(entry: Watch, prompt?: JsonObject) {
    entry.outbox = entry.outbox.then(() => {
      if (entry.lifted) return;
      deliver(entry.agentKey, {
        type: 'firefox-page', tabId: entry.tabId, method: prompt ? 'dialog' : 'dialog-closed', params: prompt ?? {},
      });
      notify({ t: 'firefox.dialog', tabId: entry.tabId, open: !!prompt });
    }).catch(() => undefined);
  }

  /** What is heard of every tab. Only what a watched tab did, or one that it opened, goes further. */
  function sessionEvent(method: string, params: any) {
    if (method === 'browsingContext.userPromptOpened') {
      const prompt = {
        type: String(params.type), message: String(params.message ?? '').slice(0, TEXT_LENGTH),
        ...(typeof params.defaultValue === 'string' ? { defaultPrompt: params.defaultValue.slice(0, TEXT_LENGTH) } : {}),
      };
      prompts.set(params.context, prompt);
      const entry = frameWatch(params.context);
      if (entry) dialog(entry, prompt);
    } else if (method === 'browsingContext.userPromptClosed') {
      prompts.delete(params.context);
      const entry = frameWatch(params.context);
      if (entry) dialog(entry);
      for (const context of [...toRelease]) {
        if (prompted(context)) continue;
        toRelease.delete(context);
        void release(context);
      }
    } else if (method === 'browsingContext.load') {
      // Once a popup shows a page it can be taken anywhere, also by the Person. Only an Agent's watch counts from then on.
      if (params.url !== 'about:blank') popups.delete(params.context);
    } else if (method === 'browsingContext.downloadWillBegin') {
      const entry = frameWatch(params.context) ?? popups.get(params.context);
      if (!entry) return;
      const download: string = params.download ?? params.navigation;
      downloads.add(download);
      notify({
        t: 'firefox.download', download, state: 'in_progress', tabId: entry.tabId, url: String(params.url),
        filename: String(params.suggestedFilename ?? ''),
      } satisfies FirefoxDownload);
    } else if (method === 'browsingContext.downloadEnd') {
      const download: string = params.download ?? params.navigation;
      if (!downloads.delete(download)) return;
      const filename: string | undefined = params.filepath ?? undefined;
      let bytes = 0;
      try { if (filename) bytes = statSync(filename).size; } catch { /* gone already */ }
      notify({
        t: 'firefox.download', download, state: params.status === 'complete' ? 'complete' : 'interrupted',
        ...(filename ? { filename } : {}), bytes,
      } satisfies FirefoxDownload);
    }
  }

  /**
   * Ends what a frame had asked for when it goes away. Firefox can send no end event for that, as for the requests
   * of a frame that was still loading when its page navigated.
   */
  function removeFrame(entry: Watch, frame: string) {
    entry.gone.add(frame);
    for (const [id, context] of entry.pending) {
      if (context !== frame) continue;
      entry.pending.delete(id);
      send(entry, 'done', () => ({ id, failure: 'NS_BINDING_ABORTED' }));
    }
  }

  function lift(context: string) {
    const entry = watches.get(context);
    if (!entry) return;
    send(entry, 'lifted', () => ({}));
    watches.delete(context);
    // Not waited for: a page with a dialog answers only once the dialog is closed.
    for (const frame of entry.frames) {
      void command('script.callFunction', { functionDeclaration: STOP_CHOOSER_TRAP, awaitPromise: false, target: { context: frame } })
        .catch(() => undefined);
    }
    for (const frame of entry.scripted) {
      void command('script.callFunction',
        { functionDeclaration: HALT_SCRIPTS, awaitPromise: false, target: { context: frame, sandbox: AGENT_SANDBOX } })
        .catch(() => undefined);
    }
    for (const [popup, opener] of popups) if (opener === entry) popups.delete(popup);
    // Delivered before the flag, which holds back everything that comes after.
    entry.outbox = entry.outbox.then(() => { entry.lifted = true; });
    void inTurn(context, async () => {
      const quietly = (method: string, params: object) => command(method, params).catch(() => undefined);
      const remove = () => command('network.removeIntercept', { intercept: entry.intercept });
      const removed = !entry.intercept || await remove().catch(remove).then(() => true, () => false);
      if (entry.emulated) for (const [method, params] of emulationCommands(context, null)) await quietly(method, params);
      // While the intercept may still pause requests, their events must still be heard, to let them go.
      if (entry.subscription && removed) await quietly('session.unsubscribe', { subscriptions: [entry.subscription] });
      if (entry.collector) await quietly('network.removeDataCollector', { collector: entry.collector });
    });
  }

  function settings(context: string, next: Settings) {
    const entry = watches.get(context);
    const gone = () => new ProtocolFailure({ code: 'USER_IN_CONTROL', message: 'The Agent does not control this tab any more.' });
    if (!entry) return Promise.reject(gone());
    return inTurn(context, async () => {
      const apply = async ({ emulation, rules }: Settings) => {
        const run = async <T>(method: string, params: object) => {
          if (watches.get(context) !== entry) throw gone();
          return command<T>(method, params);
        };
        if (JSON.stringify(emulation) !== JSON.stringify(entry.emulation)) {
          entry.emulated = true;
          for (const [method, params] of emulationCommands(context, emulation)) await run(method, params);
          entry.emulation = emulation;
        }
        entry.rules = rules;
        if (rules.length && !entry.intercept) {
          ({ intercept: entry.intercept } = await run<{ intercept: string }>('network.addIntercept',
            { phases: ['beforeRequestSent'], contexts: [context] }));
        } else if (!rules.length && entry.intercept) {
          await run('network.removeIntercept', { intercept: entry.intercept });
          entry.intercept = undefined;
        }
      };
      // No request may be paused unless its event is reported.
      await collect(entry);
      const before = { emulation: entry.emulation, rules: entry.rules };
      entry.replaced = before.rules;
      try {
        await apply(next);
      } catch (error) {
        // Firefox may have taken a part of it.
        entry.emulation = next.emulation;
        await apply(before).catch(() => undefined);
        throw error;
      } finally {
        entry.replaced = [];
      }
    });
  }

  async function answer(entry: Watch | undefined, request: { request: string; url: string }) {
    const id = { request: request.request };
    let rule: InterceptRule | undefined;
    let matched = false;
    try {
      rule = entry && matchRule([...entry.replaced, ...entry.rules], request.url.split('#')[0]);
      matched = true;
      if (!rule) await command('network.continueRequest', id);
      else if (rule.block) await command('network.failRequest', id);
      else {
        const sent = { ...(rule.contentType ? { 'Content-Type': rule.contentType } : {}), ...rule.headers };
        await command('network.provideResponse', {
          ...id, statusCode: rule.status ?? 200,
          headers: Object.entries(sent).map(([name, value]) => ({ name, value: { type: 'string', value } })),
          body: { type: 'base64', value: Buffer.from(rule.body ?? '').toString('base64') },
        });
      }
    } catch {
      // A rule that cannot be read or carried out must not let the request reach its server.
      await command(rule || !matched ? 'network.failRequest' : 'network.continueRequest', id).catch(() => undefined);
    }
  }

  async function body(context: string, requestId: string, dataType: 'request' | 'response') {
    const entry = watches.get(context);
    if (!entry?.requests.has(requestId)) {
      throw new ProtocolFailure({ code: 'BAD_REQUEST', message: 'No body of this request is kept for the tab.' });
    }
    const { bytes } = await command<{ bytes: { type: string; value: string } }>('network.getData',
      { dataType, request: requestId, collector: entry.collector });
    return { body: bytes.value, base64Encoded: bytes.type === 'base64' };
  }

  function log(entry: Watch, params: any) {
    if (params.timestamp <= entry.since) return;
    const thrown = params.type === 'javascript' && params.level === 'error';
    const [top] = params.stackTrace?.callFrames ?? [];
    send(entry, 'console', () => ({
      kind: thrown ? 'exception' : params.type === 'console' ? 'console' : 'log',
      level: params.type !== 'console' ? (params.level === 'warn' ? 'warning' : params.level)
        : params.method === 'warn' ? 'warning' : params.method,
      text: String(params.text ?? '').slice(0, TEXT_LENGTH),
      ...(params.stackTrace ? { stack: params.stackTrace } : {}),
      ...(thrown && top?.url ? { url: top.url } : {}),
    }));
  }

  return {
    watch,
    lift,
    /** Notes that a script of the Agent is about to run. False if the Agent does not drive the tab any more. */
    scripted(context: string, frame = context) {
      watches.get(context)?.scripted.add(frame);
      return watches.has(context);
    },
    liftAgent(agentKey: string) {
      for (const entry of [...watches.values()]) if (entry.agentKey === agentKey) lift(entry.context);
    },
    liftAll() {
      for (const context of [...watches.keys()]) lift(context);
    },
    /** Waits for what was asked of Firefox for a context. */
    ready: (context: string) => turns.get(context) ?? Promise.resolve(),
    prompted,
    release,
    settings,
    body,
    event(method: string, params: any) {
      if (method === 'browsingContext.contextCreated') {
        const parent = frameWatch(params.parent);
        parent?.frames.add(params.context);
        // Firefox can still report a frame under one that is gone.
        if (parent?.gone.has(params.parent)) removeFrame(parent, params.context);
        const opener = !params.parent && frameWatch(params.originalOpener);
        if (opener) popups.set(params.context, opener);
        return;
      }
      if (method === 'browsingContext.contextDestroyed') {
        const entry = frameWatch(params.context);
        const remove = ({ context, children }: Context) => {
          removeFrame(entry!, context);
          children?.forEach(remove);
        };
        if (entry && params.context !== entry.context) remove(params);
        return;
      }
      if (method === 'input.fileDialogOpened') {
        const entry = frameWatch(params.context);
        const element = params.element?.sharedId;
        if (entry && element) send(entry, 'chooser', () => ({ frameId: params.context, element }));
        return;
      }
      if (method.startsWith('browsingContext.')) return sessionEvent(method, params);
      if (method === 'log.entryAdded') {
        const entry = frameWatch(params.source?.context);
        if (entry) log(entry, params);
        return;
      }
      if (!method.startsWith('network.') || !params.request) return;
      const entry = frameWatch(params.context)
        ?? [...watches.values()].find(({ intercept }) => intercept && params.intercepts?.includes(intercept));
      const { request: id, url, headers: sent, bodySize, destination, initiatorType } = params.request;
      if (method === 'network.beforeRequestSent') {
        if (params.isBlocked) void answer(entry, { request: id, url });
        if (!entry) return;
        entry.requests.add(id);
        if (entry.requests.size > REMEMBERED_REQUESTS) entry.requests.delete(entry.requests.values().next().value!);
        send(entry, 'request', () => ({
          id, url, method: params.request.method, type: resourceType(destination ?? '', initiatorType, !!params.navigation),
          headers: headers(sent), redirected: params.redirectCount > 0, hasPostData: bodySize > 0,
        }));
        entry.pending.set(id, params.context);
        if (entry.gone.has(params.context)) removeFrame(entry, params.context);
      } else if (!entry?.requests.has(id)) {
        return;
      } else if (method === 'network.responseStarted') {
        const { status, statusText, mimeType } = params.response;
        send(entry, 'response', () => ({ id, status, statusText, mimeType, headers: headers(params.response.headers) }));
      } else {
        entry.pending.delete(id);
        const failure = method === 'network.fetchError' ? String(params.errorText || 'failed') : undefined;
        const post = bodySize > 0 && bodySize <= POST_DATA_BYTES ? body(entry.context, id, 'request').catch(() => undefined) : undefined;
        send(entry, 'done', async () => {
          const data = await post;
          return { id, ...(failure ? { failure } : {}), ...(data && !data.base64Encoded ? { postData: data.body } : {}) };
        });
      }
    },
  };
}
