import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { firefoxNavigationUrl } from '../../shared/firefox-commands.ts';
import { ProtocolFailure } from '../../shared/protocol-error.ts';
import type { JsonObject } from '../../shared/protocol.ts';
import { fail, validateNavigationTarget } from '../browser-driver.ts';
import type { BrowserDriver, NavigateOptions, TabState } from '../browser-driver.ts';
import type { BrokerClient } from '../broker-client.ts';
import { ensureFirefox } from '../start-firefox.ts';

const tools = new Set([
  'spaces_create', 'spaces_list', 'spaces_rename', 'spaces_switch', 'spaces_close',
  'browser_tabs', 'browser_navigate',
]);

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

export class FirefoxDriver implements BrowserDriver {
  readonly broker: BrokerClient;
  readonly ownTabs = new Set<number>();
  private readonly tabs = new Map<number, TabState>();
  private startup?: Promise<void>;

  constructor(broker: BrokerClient) {
    this.broker = broker;
    broker.on('event', (event) => {
      if (event.type === 'tab-closed' || event.type === 'tab-removed') {
        this.tabs.delete(event.tabId);
        this.ownTabs.delete(event.tabId);
      }
      if (event.type === 'extension' && !event.connected) {
        this.tabs.clear();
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

  async ensureTab() { return unsupported(); }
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
  listFrames = unsupported;
  resolve = unsupported;
  pointerRef = unsupported;
  snapshot = unsupported;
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
  mask = unsupported;
}
