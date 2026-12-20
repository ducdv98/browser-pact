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
  private readonly registry: SpaceRegistry;
  private readonly detach: (id: number, reason: ReturnType<typeof localFailure>) => Promise<void>;

  constructor(registry: SpaceRegistry, detach: LocalFileGuard['detach']) {
    this.registry = registry;
    this.detach = detach;
    chrome.webNavigation.onBeforeNavigate.addListener(({ tabId, frameId, url }) => {
      if (frameId === 0 && isLocalUrl(url)) this.mark(tabId);
    });
    chrome.webNavigation.onCommitted.addListener(({ tabId, frameId, url }) => {
      const tab = this.registry.byTab(tabId);
      if (frameId !== 0 || !tab) return;
      if (isLocalUrl(url)) this.mark(tabId);
      else {
        tab.local = false;
        if (tab.localDocument.signal.aborted) tab.localDocument = new AbortController();
        if (url !== 'about:blank') tab.blockedLocal = false;
      }
    });
    chrome.tabs.onUpdated.addListener((tabId, _change, tab) => {
      if (isLocalUrl(tab.pendingUrl) || isLocalUrl(tab.url)) this.mark(tabId);
    });
  }

  inspect(tab: SpaceTab, info: chrome.tabs.Tab, recover = false) {
    if (isLocalUrl(info.pendingUrl) || isLocalUrl(info.url)) this.mark(tab.tabId);
    if (recover) return;
    if (tab.local || tab.blockedLocal) {
      tab.blockedLocal = false;
      throw localFailure();
    }
  }

  mark(tabId: number) {
    const tab = this.registry.byTab(tabId);
    if (!tab) return;
    const alreadyMarked = tab.localDocument.signal.aborted;
    tab.local = true;
    tab.localDocument.abort(localFailure());
    if (!alreadyMarked && tab.managed && tab.space.summary.control === 'AGENT_CONTROL') {
      tab.blockedLocal = true;
      void chrome.tabs.update(tabId, { url: 'about:blank' }).catch(() => undefined);
    }
    void this.detach(tabId, localFailure());
  }

  inspectEvent(tabId: number, method: string, params: JsonObject, child: boolean) {
    if (method === 'Page.frameNavigated' && !child) {
      const frame = params.frame as JsonObject | undefined;
      if (frame && !frame.parentId && (isLocalUrl(frame.url) || isLocalUrl(frame.unreachableUrl))) this.mark(tabId);
    }
    if ((method === 'Page.frameStartedNavigating' || method === 'Page.navigatedWithinDocument') && !child
        && isLocalUrl(params.url)) {
      this.mark(tabId);
    }
    const tab = this.registry.byTab(tabId);
    return tab && !tab.local && !tab.blockedLocal;
  }
}
