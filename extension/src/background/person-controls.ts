import { shieldActive } from '../../../shared/control.ts';
import { dockView, validDockPosition } from '../dock.ts';
import type { DockAction, DockPosition, DockState } from '../dock.ts';
import { OVERLAY_PORT } from '../overlay-messages.ts';
import type { OverlayRequest, OverlayUpdate } from '../overlay-messages.ts';
import type { SpaceRegistry } from './spaces.ts';
import { OverlayChannel } from './overlay-channel.ts';

const positionKey = 'dockPosition';
const controlEvents = {
  'Take over': 'HUMAN_TAKEOVER',
  Pause: 'HUMAN_PAUSE',
  Resume: 'HUMAN_RESUME',
  Stop: 'HUMAN_STOP',
  'Give back': 'HUMAN_GIVE_BACK',
} as const;

function send(port: chrome.runtime.Port, message: OverlayUpdate) {
  try {
    port.postMessage(message);
  } catch {
    // The frame may have navigated before Chrome delivers onDisconnect.
  }
}

export function registerPersonControls(registry: SpaceRegistry, recovered: Promise<unknown>, channel = new OverlayChannel()) {
  const overlays = new Map<number, Set<chrome.runtime.Port>>();
  let position: DockPosition | undefined;
  const positionLoaded = chrome.storage.local.get(positionKey).then((saved) => {
    if (!position && validDockPosition(saved[positionKey])) position = saved[positionKey];
  }).catch(() => undefined);

  function stateFor(tabId: number): DockState | null {
    const summary = registry.byTab(tabId)?.space.summary;
    if (!summary) return null;
    const { control, ownerConnected, userReason, actionRequired, ownerName, statusText, error } = summary;
    return { control, ownerConnected, userReason, actionRequired, ownerName, statusText, error };
  }

  function dockAction(tabId: number, action: DockAction) {
    const space = registry.byTab(tabId)?.space;
    if (!space || !dockView(space.summary).buttons.includes(action)) return;
    switch (action) {
      case 'Side panel':
        void chrome.sidePanel.open({ tabId }).catch(() => undefined);
        break;
      case 'Dismiss':
        space.summary.error = null;
        registry.changed(space);
        break;
      default:
        registry.personControl(space, { type: controlEvents[action] });
    }
  }

  chrome.runtime.onConnect.addListener((port) => {
    const { sender } = port;
    const tabId = sender?.tab?.id;
    if (port.name !== OVERLAY_PORT || sender?.id !== chrome.runtime.id || tabId === undefined) return;
    const topFrame = sender.frameId === 0;
    let ports = overlays.get(tabId);
    if (!ports) {
      ports = new Set();
      overlays.set(tabId, ports);
    }
    ports.add(port);
    channel.register(tabId, sender.frameId ?? 0, port);
    port.onDisconnect.addListener(() => {
      ports.delete(port);
      if (!ports.size) overlays.delete(tabId);
    });
    port.onMessage.addListener((request: OverlayRequest | null) => {
      if (request?.type === 'gate-reply' || request?.type === 'claimed') {
        channel.handle(tabId, sender.frameId ?? 0, port, request);
      } else if (request?.type === 'heartbeat') {
        send(port, { type: 'state', state: stateFor(tabId) });
      } else if (request?.type === 'foreign-frame-removed') {
        const tab = registry.byTab(tabId);
        if (tab) {
          tab.foreignFrameRemovedAt = performance.now();
          tab.foreignFrames.dispatchEvent(new Event('removed'));
        }
      } else if (topFrame && request?.type === 'action') {
        dockAction(tabId, request.action);
      } else if (topFrame && request?.type === 'position' && registry.byTab(tabId) && validDockPosition(request.position)) {
        position = request.position;
        void chrome.storage.local.set({ [positionKey]: position }).catch(() => undefined);
      }
    });
    void recovered.then(() => {
      if (ports.has(port)) send(port, { type: 'state', state: stateFor(tabId) });
    });
    if (topFrame) {
      void positionLoaded.then(() => {
        if (position) send(port, { type: 'position', position });
      });
    }
  });

  function escape(tabId: number | undefined, giveBack: boolean) {
    const space = tabId === undefined ? undefined : registry.byTab(tabId)?.space;
    if (!space) return;
    if (shieldActive(space.summary)) registry.personControl(space, { type: 'HUMAN_TAKEOVER' });
    else if (giveBack && space.summary.control === 'USER_CONTROL' && registry.owner(space)) {
      registry.personControl(space, { type: 'HUMAN_GIVE_BACK' });
    }
  }

  const openOverview = () => chrome.windows.create({ url: chrome.runtime.getURL('panel.html'), type: 'popup' });
  chrome.action.onClicked.addListener((tab) => {
    void recovered.then(() => {
      escape(tab.id, false);
      return openOverview();
    }).catch(() => undefined);
  });
  chrome.commands.onCommand.addListener((command, tab) => {
    if (command === 'toggle-control') {
      void recovered.then(async () => {
        const active = tab ?? (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
        escape(active?.id, true);
      }).catch(() => undefined);
    } else if (command === 'open-overview') {
      void openOverview().catch(() => undefined);
    }
  });

  return (tabId: number) => {
    const ports = overlays.get(tabId);
    if (!ports) return;
    const state = stateFor(tabId);
    for (const port of ports) send(port, { type: 'state', state });
  };
}
