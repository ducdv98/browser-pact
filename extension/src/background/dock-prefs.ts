import { defaultDockPosition, validDockPosition } from '../dock.ts';
import type { DockPosition } from '../dock.ts';
import { OVERLAY_PORT } from '../overlay-messages.ts';
import type { OverlayRequest, OverlayUpdate } from '../overlay-messages.ts';
import type { SpaceRegistry } from './spaces.ts';

const positionKey = 'dockPosition';

export function registerDockPrefs(registry: SpaceRegistry, recovered: Promise<unknown>) {
  let position = defaultDockPosition;
  let writes = Promise.resolve();
  const loaded = recovered.then(async () => {
    const saved: unknown = (await chrome.storage.local.get(positionKey))[positionKey];
    if (validDockPosition(saved)) position = saved;
  }).catch(() => undefined);

  chrome.runtime.onConnect.addListener((port) => {
    const { sender } = port;
    const tabId = sender?.tab?.id;
    if (port.name !== OVERLAY_PORT || sender?.id !== chrome.runtime.id || sender.frameId !== 0 || tabId === undefined) return;
    port.onMessage.addListener((request: OverlayRequest | null) => {
      if (request?.type === 'position-get') {
        void loaded.then(() => {
          if (!registry.byTab(tabId)) return;
          const reply: OverlayUpdate = { type: 'position', position };
          try { port.postMessage(reply); } catch { /* the document has gone away */ }
        });
      } else if (request?.type === 'position' && validDockPosition(request.position)) {
        const { x, y, tucked } = request.position;
        const next: DockPosition = { x, y, tucked };
        void loaded.then(() => {
          if (!registry.byTab(tabId)) return;
          position = next;
          writes = writes.then(() => chrome.storage.local.set({ [positionKey]: next })).catch(() => undefined);
        });
      }
    });
  });
}
