import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { setTimeout as delay } from 'node:timers/promises';
import { maskCredentials } from '../../shared/credential-mask.ts';
import { firefoxNavigationUrl } from '../../shared/firefox-commands.ts';
import type { FirefoxFrame } from '../../shared/firefox-commands.ts';
import { ProtocolFailure } from '../../shared/protocol-error.ts';
import type { JsonObject } from '../../shared/protocol.ts';
import { fail, validateNavigationTarget } from '../browser-driver.ts';
import type { BrowserDriver, NavigateOptions, SnapshotOptions, TabState } from '../browser-driver.ts';
import type { BrokerClient } from '../broker-client.ts';
import { ambiguousTarget, fromTargetError, notFoundTarget, parseTarget } from '../selector-errors.ts';
import { buildSnapshot, createSnapshotRefs } from '../snapshot.ts';
import type { SnapshotDocument, SnapshotRefs } from '../snapshot.ts';
import { ensureFirefox } from '../start-firefox.ts';

const tools = new Set([
  'spaces_create', 'spaces_list', 'spaces_rename', 'spaces_switch', 'spaces_close',
  'browser_tabs', 'browser_navigate', 'browser_snapshot', 'browser_frames',
  'space_claim', 'space_release', 'space_handoff', 'space_resume', 'space_wait_for_control', 'space_status',
  'space_mark_error',
]);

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

function unsupported(): never {
  return fail('UNSUPPORTED', 'This browser operation is unavailable in Firefox.');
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

export class FirefoxDriver implements BrowserDriver {
  readonly broker: BrokerClient;
  readonly ownTabs = new Set<number>();
  private readonly tabs = new Map<number, TabState>();
  private readonly refs = new Map<number, Refs>();
  private startup?: Promise<void>;

  constructor(broker: BrokerClient) {
    this.broker = broker;
    broker.on('event', (event) => {
      if (event.type === 'tab-closed' || event.type === 'tab-removed') {
        this.tabs.delete(event.tabId);
        this.refs.delete(event.tabId);
        this.ownTabs.delete(event.tabId);
      }
      if (event.type === 'extension' && !event.connected) {
        this.tabs.clear();
        this.refs.clear();
        this.ownTabs.clear();
      }
    });
  }

  prepare(name: string, args: Partial<NavigateOptions> & { snapshot?: boolean }) {
    if (!tools.has(name)) fail('UNSUPPORTED', `${name} is unavailable in Firefox.`);
    if (name === 'browser_navigate') {
      validateNavigationTarget(args);
      if (args.timeoutMs !== undefined && args.timeoutMs < 0) fail('BAD_REQUEST', 'timeoutMs must be between 0 and 120000.');
      if (args.url !== undefined && !firefoxNavigationUrl(args.url)) {
        fail('PROTECTED_PAGE', 'Firefox protects this URL. Navigate to a web page.');
      }
      if (args.snapshot) fail('UNSUPPORTED', 'A navigation snapshot is unavailable in Firefox.');
    }
    return this.startup ??= this.start().finally(() => { this.startup = undefined; });
  }

  private async start() {
    await ensureFirefox(this.broker.home);
    // The holder can report ready before the extension's native connection is ready.
    const deadline = performance.now() + 5_000;
    for (;;) {
      try {
        await this.broker.request('hello', {}, 1_000);
      } catch (error) {
        if (!(error instanceof ProtocolFailure) || error.code !== 'EXTENSION_NOT_CONNECTED'
          || performance.now() >= deadline) throw error;
        await delay(50);
        continue;
      }
      return;
    }
  }

  tab(tabId: number): TabState {
    let tab = this.tabs.get(tabId);
    if (!tab) {
      tab = {
        tabId, navigations: 0, sameDocument: 0, net: new Map(), console: [],
        rules: [], ruleCounter: 0, pauses: 0, windowOpens: 0, byTool: { navigations: 0, sameDocument: 0 },
      };
      this.tabs.set(tabId, tab);
    }
    return tab;
  }

  knownTab(tabId: number) { return this.tabs.get(tabId); }

  onPage<T>(_name: string, _tabId: number, run: () => Promise<T>) { return run(); }

  navigate(options: NavigateOptions) {
    return this.broker.request<JsonObject>('tabs.navigate', options, Math.max(60_000, options.timeoutMs + 5_000));
  }

  async ensureTab(tabId: number) { return this.tab(tabId); }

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
    const rooted = spec ? rootRef(root!, frames, refs) : root;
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
  spaceOfTab = unsupported;
  watchControl = unsupported;
  time = unsupported;
  goOn = unsupported;
  resumed = unsupported;
  evaluate = unsupported;
  evaluateForTool = unsupported;
  evaluateHandle = unsupported;
  callFunction = unsupported;
  callFunctionHandle = unsupported;
  releaseHandle = unsupported;
  isDocumentGone = unsupported;
  frames = unsupported;
  resolve = unsupported;
  pointerRef = unsupported;
  pageState = unsupported;
  click = unsupported;
  movePointer = unsupported;
  wheel = unsupported;
  prepareTyping = unsupported;
  prepareKeyPress = unsupported;
  checkDragTargets = unsupported;
  drag = unsupported;
  viewportCenter = unsupported;
  screenshot = unsupported;
  answerDialog = unsupported;
  setFiles = unsupported;
  uploadThroughChooser = unsupported;
  downloads = unsupported;
  capabilities = unsupported;
  pageEnvironment = unsupported;
  onRequestFinished = unsupported;
  responseBody = unsupported;
  requestBody = unsupported;
  changeSettings = unsupported;
  leaving = unsupported;
  leftPage = unsupported;
  inFlight = unsupported;
  requestsDone = unsupported;
  requestedSince = unsupported;
  lastActivity = unsupported;
  requestSummary = unsupported;
  mask<T>(value: T) { return maskCredentials(value) as T; }
}
