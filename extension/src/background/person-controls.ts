import { cancelledKeysStopShortcuts, gestureCommands, openPanel } from '#extension-platform';
import { shieldActive } from '../../../shared/control.ts';
import { dockView } from '../dock.ts';
import type { DockAction, DockState } from '../dock.ts';
import { OVERLAY_PORT } from '../overlay-messages.ts';
import type { OverlayRequest, OverlayUpdate } from '../overlay-messages.ts';
import type { Space, SpaceRegistry } from './spaces.ts';
import { OverlayChannel } from './overlay-channel.ts';
import type { ElementPicker } from './element-picker.ts';
import { focusClient } from './focus-client.ts';
import { followFrontWindow } from './front-window.ts';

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

export function registerPersonControls(registry: SpaceRegistry, recovered: Promise<unknown>, channel = new OverlayChannel(), picker?: ElementPicker,
    openOverview: () => void = () => {}) {
  const overlays = new Map<number, Set<chrome.runtime.Port>>();
  const isFront = followFrontWindow((windowIds) => {
    for (const tabId of overlays.keys()) {
      const windowId = registry.byTab(tabId)?.space.windowId;
      if (windowId !== undefined && windowIds.includes(windowId)) updateOverlays(tabId);
    }
  });

  function stateFor(tabId: number): DockState | null {
    const tab = registry.byTab(tabId);
    if (!tab) return null;
    const { summary } = tab.space;
    const { control, ownerConnected, userReason, actionRequired, ownerName, statusText, error } = summary;
    return { control, ownerConnected, userReason, actionRequired, ownerName, statusText, error, recording: tab.recording, front: isFront(tab.space.windowId) };
  }

  function dockAction(tabId: number, action: DockAction) {
    const space = registry.byTab(tabId)?.space;
    if (!space || !dockView(space.summary).buttons.includes(action)) return;
    switch (action) {
      case 'Side panel':
        void openPanel(tabId).catch(() => undefined);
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
      if (request?.type === 'gate-reply' || request?.type === 'claimed' || request?.type === 'human-button'
        || request?.type === 'dock-pointer' || request?.type === 'human-key' || request?.type === 'mouse-moved'
        || request?.type === 'human-press') {
        channel.handle(tabId, sender.frameId ?? 0, port, request);
        const windowId = registry.byTab(tabId)?.space.windowId;
        if (windowId !== undefined && request.type === 'human-key') focusClient.keyTyped(windowId);
        if (windowId !== undefined && request.type === 'mouse-moved') focusClient.mouseMoved(windowId);
        if (windowId !== undefined && (request.type === 'human-press' || (request.type === 'dock-pointer' && request.pressed))) focusClient.personStays(windowId);
      } else if (request?.type === 'element-pick-input') {
        const tab = registry.byTab(tabId);
        if (tab?.space.summary.control === 'USER_CONTROL') picker?.input(tab, sender.frameId ?? 0, port, request);
      } else if (request?.type === 'shortcut' && cancelledKeysStopShortcuts) {
        const space = registry.byTab(tabId)?.space;
        if (request.command === 'open-overview') openOverview();
        else if (request.command === 'toggle-control' && space) toggle(space);
      } else if (request?.type === 'heartbeat') {
        send(port, { type: 'state', state: stateFor(tabId) });
      } else if (request?.type === 'dock-focus') {
        channel.post(tabId, 0, { type: 'dock-focus', backward: request.backward === true });
      } else if (request?.type === 'foreign-frame-removed') {
        const tab = registry.byTab(tabId);
        if (tab) {
          tab.foreignFrameRemovedAt = performance.now();
          tab.foreignFrames.dispatchEvent(new Event('removed'));
        }
      } else if (topFrame && request?.type === 'action') {
        dockAction(tabId, request.action);
      }
    });
    if (cancelledKeysStopShortcuts) {
      // Read for each document, so a shortcut that the Person changed counts from the next page.
      void chrome.commands.getAll().then((commands) => {
        const shortcuts = commands.flatMap(({ name, shortcut }) => name && shortcut
          ? [{ command: name, shortcut, gesture: gestureCommands.includes(name) }] : []);
        if (ports.has(port)) send(port, { type: 'shortcuts', shortcuts });
      });
    }
    void recovered.then(() => {
      if (ports.has(port)) {
        send(port, { type: 'state', state: stateFor(tabId) });
        picker?.connectFrame(tabId, sender.frameId ?? 0, port);
      }
    });
  });

  async function toggleControl() {
    // On Wayland getLastFocused can still name the previous window after a new one takes the focus.
    const focused = (await chrome.windows.getAll()).find((window) => window.focused);
    if (focused?.id === undefined) return;
    const space = registry.spaceInWindow(focused.id);
    if (space) toggle(space);
  }

  function toggle(space: Space) {
    if (shieldActive(space.summary)) registry.personControl(space, { type: 'HUMAN_TAKEOVER' });
    else if (space.summary.control === 'USER_CONTROL' && registry.owner(space)) {
      registry.personControl(space, { type: 'HUMAN_GIVE_BACK' });
    }
  }

  chrome.commands.onCommand.addListener((command) => {
    if (command === 'toggle-control') {
      void recovered.then(toggleControl).catch(() => undefined);
    }
  });

  function updateOverlays(tabId: number) {
    const ports = overlays.get(tabId);
    if (!ports) return;
    const state = stateFor(tabId);
    for (const port of ports) send(port, { type: 'state', state });
  }

  return updateOverlays;
}
