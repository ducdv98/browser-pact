import type { NavigationEvent } from '../../../shared/protocol.ts';
import type { SpaceRegistry } from './spaces.ts';

/** Tells the Owner what the top documents of its managed tabs do. Firefox has no debugger to say it. */
export function reportNavigations(registry: SpaceRegistry) {
  const report = (phase: NavigationEvent['phase'], tabId: number, url: string) => {
    const tab = registry.byTab(tabId);
    if (tab?.managed) registry.emit(tab.space, { type: 'navigation', tabId, phase, url });
  };
  const top = (phase: NavigationEvent['phase']) => ({ tabId, frameId, url }: { tabId: number; frameId: number; url: string }) => {
    if (frameId === 0) report(phase, tabId, url);
  };
  chrome.webNavigation.onBeforeNavigate.addListener(top('start'));
  chrome.webNavigation.onCommitted.addListener(top('commit'));
  chrome.webNavigation.onCompleted.addListener(top('done'));
  chrome.webNavigation.onErrorOccurred.addListener(top('done'));
  chrome.webNavigation.onHistoryStateUpdated.addListener(top('same-document'));
  chrome.webNavigation.onReferenceFragmentUpdated.addListener(top('same-document'));
  chrome.webNavigation.onCreatedNavigationTarget.addListener(({ sourceTabId, url }) => report('popup', sourceTabId, url));
}
