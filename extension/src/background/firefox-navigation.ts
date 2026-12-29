import { firefoxNavigationUrl } from '../../../shared/firefox-commands.ts';
import type { FirefoxApproval, FirefoxReply, FirefoxStep } from '../../../shared/firefox-commands.ts';
import { isLocalUrl, LOCAL_URL_MESSAGE } from '../../../shared/local-url.ts';
import type { OperationArgs } from '../../../shared/protocol.ts';
import { failure } from './failure.ts';
import { interruptible } from './space-queue.ts';
import type { SpaceTab } from './spaces.ts';

export type SendFirefoxStep = <T>(step: FirefoxStep, signal: AbortSignal) => Promise<T>;
type Page = { url: string; title: string; loaded: boolean; matched: boolean; invalid: boolean };

const delay = (signal: AbortSignal) => interruptible(new Promise<void>((resolve) => setTimeout(resolve, 50)), signal);

export class FirefoxApprovals {
  private readonly waiting = new Map<number, (reply: FirefoxReply) => void>();

  forRequest(requestId: number, post: (message: FirefoxApproval) => void): SendFirefoxStep {
    let id = 0;
    return async <T>(step: FirefoxStep, signal: AbortSignal) => {
      signal.throwIfAborted();
      const sequence = ++id;
      const result = Promise.withResolvers<T>();
      this.waiting.set(requestId, (reply) => {
        if (reply.id !== sequence) return;
        if (reply.ok) result.resolve(reply.result as T);
        else result.reject(failure(reply.error.code, reply.error.message));
      });
      try {
        post({ t: 'firefox.step', requestId, id: sequence, step });
        return await interruptible(result.promise, signal);
      } finally {
        this.waiting.delete(requestId);
      }
    };
  }

  receive(reply: FirefoxReply) { this.waiting.get(reply.requestId)?.(reply); }
}

export class FirefoxNavigation {
  private readonly contexts = new WeakMap<SpaceTab, string>();
  /** Told each time a tab's context is about to be used. */
  private readonly found: (tab: SpaceTab, context: string) => void;

  constructor(found: (tab: SpaceTab, context: string) => void = () => {}) {
    this.found = found;
  }

  async navigate(
    tab: SpaceTab, args: OperationArgs['tabs.navigate'], current: chrome.tabs.Tab,
    approve: SendFirefoxStep, inspect: () => Promise<chrome.tabs.Tab>,
    mutate: <T>(run: () => T | Promise<T>) => Promise<T>, signal: AbortSignal,
    observe: (wait: 'commit' | 'load') => { ready: Promise<void>; dispose(): void },
  ) {
    const { url, waitUntil = 'load', waitFor, ignoreCache = false } = args;
    const initial = current.url ?? '';
    const seedPage = chrome.runtime.getURL('firefox-tab.html');
    const onSeed = initial.startsWith(seedPage + '#');
    const seeded = initial === 'about:blank' || onSeed;
    if (!seeded && !firefoxNavigationUrl(initial)) {
      throw failure('PROTECTED_PAGE', 'Firefox protects this page. Open a web page in a new tab.');
    }
    let context = this.contexts.get(tab);
    const needsSeed = !context && seeded;
    if (!context) {
      context = needsSeed
        ? await this.fromBlank(tab, initial, seedPage, approve, inspect, mutate, signal)
        : await this.fromFrames(tab, approve, mutate, signal);
      this.contexts.set(tab, context);
    }
    if (needsSeed || onSeed) await this.leaveSetup(context, approve, signal);
    this.found(tab, context);
    const destination = url ?? (needsSeed || onSeed ? 'about:blank' : undefined);
    const bypassCache = destination === undefined && ignoreCache;
    // Register the wait after setup, so the setup page cannot satisfy it.
    const events = bypassCache && waitUntil === 'load' ? observe('load')
      : waitUntil === 'commit' || waitUntil === 'none' && waitFor !== undefined ? observe('commit') : undefined;
    try {
      const wait = waitUntil === 'load' ? 'complete' : 'none';
      // Cache-bypassing reload is available through the extension's tab API.
      if (bypassCache) await mutate(() => chrome.tabs.reload(tab.tabId, { bypassCache: true }));
      else await approve(destination === undefined
        ? { kind: 'reload', context, wait } : { kind: 'navigate', context, url: destination, wait }, signal);
      if (waitUntil === 'none' && waitFor === undefined) {
        return { url: destination ?? initial, loaded: false };
      }
      await events?.ready;
      for (;;) {
        const page = await approve<Page>({ kind: 'page', context, selector: waitFor }, signal);
        if (isLocalUrl(page.url)) throw failure('LOCAL_FILE', LOCAL_URL_MESSAGE);
        if (page.invalid) throw failure('BAD_REQUEST', 'waitFor must be a valid CSS selector.');
        if (waitFor === undefined || page.matched) {
          return { url: page.url, title: page.title, loaded: page.loaded,
            ...(waitFor === undefined ? {} : { waitFor: { selector: waitFor, matched: true } }) };
        }
        await delay(signal);
      }
    } finally {
      events?.dispose();
    }
  }

  async read(
    tab: SpaceTab, op: 'tabs.snapshot' | 'tabs.frames', args: OperationArgs['tabs.snapshot'], current: chrome.tabs.Tab,
    approve: SendFirefoxStep, inspect: () => Promise<chrome.tabs.Tab>,
    mutate: <T>(run: () => T | Promise<T>) => Promise<T>, pauses: () => number, signal: AbortSignal,
  ) {
    const refuse = (url: string) => {
      if (isLocalUrl(url)) throw failure('LOCAL_FILE', LOCAL_URL_MESSAGE);
      if (!firefoxNavigationUrl(url)) throw failure('PROTECTED_PAGE', 'Firefox protects this page. Open a web page in a new tab.');
    };
    const url = current.url ?? '';
    const onSeed = url.startsWith(chrome.runtime.getURL('firefox-tab.html') + '#');
    let context = this.contexts.get(tab);
    // A tab that has shown no page has nothing to read, and finding its context would change it.
    if (onSeed || !context && url === 'about:blank') return { blank: true };
    refuse(url);
    if (!context) {
      context = await this.fromFrames(tab, approve, mutate, signal);
      this.contexts.set(tab, context);
    }
    this.found(tab, context);
    for (;;) {
      const before = pauses();
      await approve(op === 'tabs.frames' ? { kind: 'frames', context } : { kind: 'snapshot', context, root: args.root }, signal);
      // Waits while the Agent is paused. What was read before a pause is read again after it.
      await mutate(() => undefined);
      if (pauses() === before) break;
    }
    // The page can have gone elsewhere while it was read.
    refuse((await inspect()).url ?? '');
    return { blank: false };
  }

  /** The context that a tab is already known by. Nothing is done on the page to find it. */
  known(tab: SpaceTab) {
    return this.contexts.get(tab);
  }

  /** The context of a tab that shows a web page. A tab that has shown none has no input to take and nothing to run. */
  async context(
    tab: SpaceTab, current: chrome.tabs.Tab, approve: SendFirefoxStep,
    mutate: <T>(run: () => T | Promise<T>) => Promise<T>, signal: AbortSignal,
  ) {
    const url = current.url ?? '';
    if (isLocalUrl(url)) throw failure('LOCAL_FILE', LOCAL_URL_MESSAGE);
    let context = this.contexts.get(tab);
    if (url.startsWith(chrome.runtime.getURL('firefox-tab.html') + '#') || !context && url === 'about:blank') {
      throw failure('ELEMENT_NOT_ACTIONABLE', 'The tab is blank. Navigate to a web page first.');
    }
    if (!firefoxNavigationUrl(url)) throw failure('PROTECTED_PAGE', 'Firefox protects this page. Open a web page in a new tab.');
    if (!context) {
      context = await this.fromFrames(tab, approve, mutate, signal);
      this.contexts.set(tab, context);
    }
    this.found(tab, context);
    return context;
  }

  /** As `context`, but a blank tab gets one too, so that what is set on it holds for its first page. */
  async contextToSet(
    tab: SpaceTab, current: chrome.tabs.Tab, approve: SendFirefoxStep, inspect: () => Promise<chrome.tabs.Tab>,
    mutate: <T>(run: () => T | Promise<T>) => Promise<T>, signal: AbortSignal,
  ) {
    const url = current.url ?? '';
    const seedPage = chrome.runtime.getURL('firefox-tab.html');
    const onSeed = url.startsWith(seedPage + '#');
    if (!onSeed && url !== 'about:blank') return this.context(tab, current, approve, mutate, signal);
    let context = this.contexts.get(tab);
    // A page written into a blank tab would be lost on the way to the setup page.
    if (!context && !onSeed && await this.written(tab, current, mutate, signal)) {
      context = await this.fromFrames(tab, approve, mutate, signal);
      this.contexts.set(tab, context);
    }
    const needsSeed = !context;
    if (!context) {
      context = await this.fromBlank(tab, url, seedPage, approve, inspect, mutate, signal);
      this.contexts.set(tab, context);
    }
    if (needsSeed || onSeed) await this.leaveSetup(context, approve, signal);
    this.found(tab, context);
    return context;
  }

  private async written(
    tab: SpaceTab, current: chrome.tabs.Tab, mutate: <T>(run: () => T | Promise<T>) => Promise<T>, signal: AbortSignal,
  ) {
    try {
      const [found] = await mutate(() => chrome.scripting.executeScript({
        target: { tabId: tab.tabId },
        func: () => !!(document.head?.hasChildNodes() || document.body?.hasChildNodes()),
      }));
      return found?.result === true;
    } catch {
      signal.throwIfAborted();
      // A page that another one opened may hold what this cannot see.
      return current.openerTabId !== undefined;
    }
  }

  /** Firefox refuses to collect or intercept on the private setup page, which is one of the extension's own. */
  private async leaveSetup(context: string, approve: SendFirefoxStep, signal: AbortSignal) {
    await approve({ kind: 'navigate', context, url: 'about:blank', wait: 'complete' }, signal);
  }

  /** Whether the tab shows a web page. */
  shows(current: chrome.tabs.Tab) {
    return firefoxNavigationUrl(current.url ?? '') && current.url !== 'about:blank';
  }

  private async fromBlank(
    tab: SpaceTab, current: string, seedPage: string, approve: SendFirefoxStep, inspect: () => Promise<chrome.tabs.Tab>,
    mutate: <T>(run: () => T | Promise<T>) => Promise<T>, signal: AbortSignal,
  ) {
    const seedUrl = current.startsWith(seedPage + '#') ? current : seedPage + '#' + crypto.randomUUID();
    if (current !== seedUrl) await mutate(() => chrome.tabs.update(tab.tabId, { url: seedUrl }));
    for (;;) {
      const info = await inspect();
      if (info.url === seedUrl) {
        const context = await this.findContext(tab.tabId, approve, signal);
        if (context) return context;
      } else if (info.url !== current) {
        throw failure('PAGE_NAVIGATED', 'The Firefox tab changed while preparing it. Check the tab before retrying.');
      }
      await delay(signal);
    }
  }

  private async fromFrames(
    tab: SpaceTab, approve: SendFirefoxStep,
    mutate: <T>(run: () => T | Promise<T>) => Promise<T>, signal: AbortSignal,
  ) {
    const existing = await this.findContext(tab.tabId, approve, signal);
    if (existing) return existing;

    // The browser assigns the frame ID. The page controls neither the tab reported by
    // getAllFrames nor the top-level context that BiDi reports for that ID.
    const marker = 'browser-pact-frame-' + crypto.randomUUID();
    const target = { tabId: tab.tabId };
    await mutate(() => chrome.scripting.executeScript({
      target, args: [marker],
      func: (id) => {
        const frame = document.createElement('iframe');
        frame.hidden = true;
        frame.id = id;
        document.documentElement.append(frame);
      },
    })).catch((error: unknown) => {
      signal.throwIfAborted();
      if (error instanceof Error && 'code' in error) throw error;
      throw failure('PROTECTED_PAGE', 'Firefox could not identify this tab. Open a web page in a new tab.');
    });
    try {
      const deadline = performance.now() + 1_000;
      do {
        const context = await this.findContext(tab.tabId, approve, signal);
        if (context) return context;
        await delay(signal);
      } while (performance.now() < deadline);
      throw failure('PROTECTED_PAGE', 'Firefox could not identify this tab. Open a web page in a new tab.');
    } finally {
      // A tab that the Agent may not change any more keeps the hidden frame until it navigates.
      await mutate(() => chrome.scripting.executeScript({
        target, args: [marker], func: (id) => document.getElementById(id)?.remove(),
      })).catch(() => undefined);
    }
  }

  private async findContext(tabId: number, approve: SendFirefoxStep, signal: AbortSignal) {
    const frames = await chrome.webNavigation.getAllFrames({ tabId });
    const frameIds = frames?.map(({ frameId }) => frameId).filter((frameId) => frameId > 0) ?? [];
    return frameIds.length ? approve<string | null>({ kind: 'context', frameIds }, signal) : null;
  }
}
