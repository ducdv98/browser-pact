import { shieldActive } from '../../../shared/control.ts';
import type { BrowserIdentity, JsonObject } from '../../../shared/protocol.ts';
import { activeTab, hostAndPath } from '../overview/cards.ts';
import { OVERVIEW_PORT, isOverviewSender } from '../overview/messages.ts';
import type { OverviewRequest, OverviewUpdate } from '../overview/messages.ts';
import type { Capture } from './capture.ts';
import type { SpaceRegistry } from './spaces.ts';

function browserIdentity(): BrowserIdentity {
  const agent = navigator as Navigator & { userAgentData?: { brands: { brand: string }[] } };
  if (/\bFirefox\//.test(agent.userAgent)) return { key: 'firefox', name: 'Firefox' };
  const brands = agent.userAgentData?.brands.map(({ brand }) => brand) ?? [];
  if (brands.includes('Brave')) return { key: 'brave', name: 'Brave' };
  if (brands.includes('Microsoft Edge') || /\bEdg\//.test(agent.userAgent)) return { key: 'edge', name: 'Microsoft Edge' };
  if (brands.includes('Google Chrome')) return { key: 'chrome', name: 'Google Chrome' };
  if (brands.includes('Chromium')) return { key: 'chromium', name: 'Chromium' };
  return { key: 'unknown' };
}

export function registerOverviewFeed(registry: SpaceRegistry, recovered: Promise<unknown>, capture: Capture) {
  const ports = new Set<chrome.runtime.Port>();
  const previews = new Map<number, Promise<string | null>>();
  const browser = browserIdentity();
  const { version } = chrome.runtime.getManifest();
  let brokerConnected = false;
  let update: JsonObject | undefined;
  let ready = false;
  let scheduled = false;

  function state(): OverviewUpdate {
    return {
      type: 'state', brokerConnected, browser, version, update,
      spaces: Array.from(registry.liveSpaces(), (space) => {
        const snapshot = registry.snapshot(space);
        return {
          ...snapshot, lastActivityAt: space.lastActivityAt,
          address: hostAndPath(activeTab(snapshot)?.url),
          tabs: snapshot.tabs.map(({ url: _url, ...tab }) => tab),
        };
      }),
      savedSpaces: registry.listSaved(),
    };
  }

  function send(port: chrome.runtime.Port, message: OverviewUpdate) {
    if (!ports.has(port)) return;
    try {
      port.postMessage(message);
    } catch {
      ports.delete(port);
    }
  }

  function changed() {
    if (!ready || !ports.size || scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (!ports.size) return;
      const current = state();
      for (const port of ports) send(port, current);
    });
  }

  async function preview(port: chrome.runtime.Port, spaceId: number) {
    const space = registry.liveSpace(spaceId);
    const tab = space && [...space.tabs.values()].find((tab) => tab.info.active);
    if (!tab || !space || space.closed) return;
    const { tabId } = tab;
    let pending = previews.get(tabId);
    if (!pending) {
      pending = capture.preview(tab, tab.managed && shieldActive(space.summary) && !!registry.owner(space))
        .catch(() => null).finally(() => previews.delete(tabId));
      previews.set(tabId, pending);
    }
    const image = await pending;
    if (image) send(port, { type: 'preview', tabId, spaceId, image });
  }

  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== OVERVIEW_PORT || !isOverviewSender(port.sender)) return;
    ports.add(port);
    port.onDisconnect.addListener(() => { ports.delete(port); });
    port.onMessage.addListener((request: OverviewRequest | null) => {
      if (ready && request?.type === 'preview' && Number.isSafeInteger(request.spaceId)) void preview(port, request.spaceId);
    });
    if (ready) send(port, state());
  });

  void recovered.then(() => {
    ready = true;
    changed();
  });

  return {
    changed,
    setBrokerConnected(connected: boolean) {
      brokerConnected = connected;
      changed();
    },
    setUpdate(next: JsonObject) {
      update = next;
      changed();
    },
  };
}
