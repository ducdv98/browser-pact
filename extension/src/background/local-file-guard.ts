import { debuggerAvailable, pendingTabUrl } from '#extension-platform';
import { isLocalUrl, LOCAL_URL_MESSAGE } from '../../../shared/local-url.ts';
import type { JsonObject } from '../../../shared/protocol.ts';
import { failure } from './failure.ts';
import type { SpaceRegistry, SpaceTab } from './spaces.ts';

const filePattern = { urlPattern: 'file:*', requestStage: 'Request' };

export function guardedFetch(params: Record<string, unknown> = {}) {
  const patterns = params.patterns;
  if (patterns !== undefined && !Array.isArray(patterns)) {
    throw failure('BAD_REQUEST', 'Fetch patterns must be an array.');
  }
  return { ...params, patterns: [filePattern, ...(patterns ?? [{ urlPattern: '*' }])] };
}

export const guardOnly = { patterns: [filePattern] };

export function localFailure() {
  return failure('LOCAL_FILE', `${LOCAL_URL_MESSAGE} Navigate to a web page to continue.`);
}

export class LocalFileGuard {
  private readonly pending = new Map<number, {
    denials: Set<Promise<unknown>>;
    cleanUp: () => Promise<void>;
    committedUrl?: string;
  }>();
  private readonly registry: SpaceRegistry;
  private readonly detach: (id: number, reason: ReturnType<typeof localFailure>) => Promise<void>;

  constructor(registry: SpaceRegistry, detach: LocalFileGuard['detach']) {
    this.registry = registry;
    this.detach = detach;
    if (!debuggerAvailable) return;
    chrome.webNavigation.onBeforeNavigate.addListener(({ tabId, frameId, url }) => {
      if (frameId === 0 && isLocalUrl(url)) this.mark(tabId);
    });
    chrome.webNavigation.onCommitted.addListener(({ tabId, frameId, url }) => {
      const tab = this.registry.byTab(tabId);
      if (frameId !== 0 || !tab) return;
      if (isLocalUrl(url)) this.mark(tabId, undefined, true);
      else if (tab.localDocument.signal.aborted) {
        const pending = this.pending.get(tabId);
        if (pending) {
          pending.committedUrl = url;
          void pending.cleanUp();
        } else this.clear(tab, url);
      } else {
        this.clear(tab, url);
      }
    });
    chrome.webNavigation.onErrorOccurred.addListener(({ tabId, frameId, url }) => {
      if (frameId === 0 && isLocalUrl(url)) this.mark(tabId, undefined, true);
    });
    chrome.tabs.onUpdated.addListener((tabId, _change, tab) => {
      if (isLocalUrl(tab.url)) this.mark(tabId, undefined, true);
      else if (isLocalUrl(pendingTabUrl(tab))) this.mark(tabId);
    });
  }

  inspect(tab: SpaceTab, info: chrome.tabs.Tab, recover = false) {
    if (isLocalUrl(info.url)) this.mark(tab.tabId, undefined, true);
    else if (isLocalUrl(pendingTabUrl(info))) this.mark(tab.tabId);
    if (recover) return;
    if (tab.local || tab.blockedLocal) {
      tab.blockedLocal = false;
      throw localFailure();
    }
  }

  private clear(tab: SpaceTab, url: string) {
    tab.local = false;
    if (tab.localDocument.signal.aborted) tab.localDocument = new AbortController();
    if (url !== 'about:blank') tab.blockedLocal = false;
  }

  mark(tabId: number, deny?: () => Promise<unknown>, finished = false) {
    const tab = this.registry.byTab(tabId);
    if (!tab) return;
    const document = tab.localDocument;
    const alreadyMarked = document.signal.aborted;
    tab.local = true;
    const reason = localFailure();
    document.abort(reason);
    let pending = this.pending.get(tabId);
    if (!pending) {
      if (alreadyMarked && !deny) return;
      const denials = new Set<Promise<unknown>>();
      let cleaning = false;
      const cleanup = async () => {
        if (cleaning) return;
        cleaning = true;
        try {
          while (denials.size) await Promise.all(denials);
          if (tab.lifetime.signal.aborted) return;
          if (pending?.committedUrl === undefined && tab.managed && tab.space.summary.control === 'AGENT_CONTROL') {
            tab.blockedLocal = true;
            void chrome.tabs.update(tabId, { url: 'about:blank' }).catch(() => undefined);
          }
          await this.detach(tabId, reason);
        } finally {
          if (pending?.committedUrl !== undefined) this.clear(tab, pending.committedUrl);
          this.pending.delete(tabId);
        }
      };
      pending = { denials, cleanUp: cleanup };
      this.pending.set(tabId, pending);
    }
    pending.committedUrl = undefined;
    if (deny) {
      const { denials } = pending;
      const denial = deny().catch(() => undefined).finally(() => denials.delete(denial));
      denials.add(denial);
    }
    // Start notifications can precede Fetch.requestPaused. Keep the session
    // attached until a denial is sent or Chrome reports a terminal navigation.
    if (deny || finished) void pending.cleanUp();
  }

  inspectEvent(tabId: number, method: string, params: JsonObject, child: boolean) {
    if (method === 'Page.frameNavigated' && !child) {
      const frame = params.frame as JsonObject | undefined;
      if (frame && !frame.parentId && (isLocalUrl(frame.url) || isLocalUrl(frame.unreachableUrl))) this.mark(tabId, undefined, true);
    }
    if ((method === 'Page.frameStartedNavigating' || method === 'Page.navigatedWithinDocument') && !child
        && isLocalUrl(params.url)) {
      this.mark(tabId);
    }
    const tab = this.registry.byTab(tabId);
    return tab && !tab.local && !tab.blockedLocal;
  }
}
