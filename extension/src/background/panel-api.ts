import { debuggerAvailable } from '#extension-platform';
import type { OperationArgs } from '../../../shared/protocol.ts';
import { MAX_GIVE_BACK_NOTE_CHARS } from '../../../shared/protocol.ts';
import { dockView } from '../dock.ts';
import { hostAndPath } from '../overview/cards.ts';
import { PANEL_PAGE, PANEL_PORT } from '../panel/messages.ts';
import type { PanelControl, PanelRequest, PanelState, PanelUpdate } from '../panel/messages.ts';
import type { PanelCapture } from './panel-capture.ts';
import type { GiveBackNotes } from './give-back-notes.ts';
import type { ElementPicker } from './element-picker.ts';
import type { Agent, SpaceRegistry, SpaceTab } from './spaces.ts';

const controlEvents = {
  'take-over': { type: 'HUMAN_TAKEOVER' },
  pause: { type: 'HUMAN_PAUSE' },
  resume: { type: 'HUMAN_RESUME' },
  stop: { type: 'HUMAN_STOP' },
  'give-back': { type: 'HUMAN_GIVE_BACK' },
} as const;

function availableActions({ space: { summary } }: SpaceTab): PanelControl[] {
  switch (summary.control) {
    case 'AGENT_CONTROL': return ['take-over', 'pause', 'stop'];
    case 'AGENT_PAUSED': return ['take-over', 'resume', 'stop'];
    case 'USER_CONTROL': return summary.ownerConnected ? ['give-back', 'stop'] : [];
    case 'STOPPED': return [];
  }
}

export function registerPanel(registry: SpaceRegistry, recovered: Promise<unknown>, capture: PanelCapture, notes: GiveBackNotes, picker: ElementPicker) {
  const panels = new Set<() => void>();
  const evidence = new Map<SpaceTab, { owner: Agent; data: Pick<PanelState, 'report' | 'recording'> }>();
  const copies = new Map<string, { tab: SpaceTab; owner: Agent; send: (chunk: string, done: boolean) => void }>();

  function changed() {
    for (const [tab, { owner }] of evidence) {
      if (tab.lifetime.signal.aborted || registry.owner(tab.space) !== owner) evidence.delete(tab);
    }
    for (const refresh of panels) refresh();
  }

  async function publish(agent: Agent, { tabId, report, recording }: OperationArgs['panel.report']) {
    const tab = await registry.getTab(tabId, agent);
    tab.lifetime.signal.throwIfAborted();
    registry.requireOwner(tab.space, agent);
    const previous = evidence.get(tab);
    const data = previous?.owner === agent ? previous.data : {};
    if (report !== undefined && report.revision > (data.report?.revision ?? 0)) data.report = report;
    if (recording !== undefined) data.recording = recording;
    evidence.set(tab, { owner: agent, data });
    changed();
    return { ok: true };
  }

  function copyChunk(agent: Agent, { tabId, requestId, chunk, done }: OperationArgs['panel.report-copy']) {
    const copy = copies.get(requestId);
    if (copy?.tab.tabId === tabId && copy.owner === agent && registry.owner(copy.tab.space) === agent) {
      copy.send(chunk, done);
    }
    return { ok: true };
  }

  chrome.tabs.onActivated.addListener(changed);
  chrome.tabs.onAttached.addListener(changed);
  chrome.tabs.onDetached.addListener(changed);

  chrome.runtime.onConnect.addListener((port) => {
    const sender = port.sender;
    if (port.name !== PANEL_PORT || sender?.id !== chrome.runtime.id ||
        sender.url !== chrome.runtime.getURL(PANEL_PAGE) ||
        (sender.frameId !== undefined && sender.frameId !== 0)) return;
    const pageTabId = sender.tab?.id;
    let panelWindowId: number | undefined;

    async function activeTab() {
      await recovered;
      const windowId = pageTabId === undefined ? panelWindowId : (await chrome.tabs.get(pageTabId)).windowId;
      if (windowId === undefined || windowId < 0) return;
      const [active] = await chrome.tabs.query({ windowId, active: true });
      const tab = active?.id === undefined ? undefined : registry.byTab(active.id);
      if (tab && !tab.space.closed && tab.space.windowId === windowId) return tab;
    }

    let revision = 0;
    let watchedTab: SpaceTab | undefined;
    let traffic: ReturnType<PanelCapture['watch']> | undefined;
    let detailId: number | undefined;
    let copyId: string | undefined;
    let copyTimer: ReturnType<typeof setTimeout> | undefined;

    function cancelCopy() {
      if (copyId) copies.delete(copyId);
      copyId = undefined;
      clearTimeout(copyTimer);
    }

    function disconnect() {
      panels.delete(refresh);
      picker.disconnectPanel(port);
      traffic?.close();
      cancelCopy();
    }

    function send(message: PanelUpdate) {
      try {
        port.postMessage(message);
      } catch (error) {
        console.warn('Could not update the Space panel', error);
        disconnect();
      }
    }

    function refresh() {
      const requested = ++revision;
      void activeTab().catch(() => undefined).then((tab) => {
        if (!panels.has(refresh) || requested !== revision) return;
        if (watchedTab !== tab) {
          cancelCopy();
          traffic?.close();
          watchedTab = tab;
          traffic = debuggerAvailable && tab ? capture.watch(tab, refresh) : undefined;
          detailId = undefined;
        }
        const actions = tab ? availableActions(tab) : [];
        const message: PanelUpdate = {
          type: 'state',
          state: tab ? {
            tabId: tab.tabId,
            spaceName: tab.space.summary.name,
            address: tab.local ? '' : hostAndPath(tab.info.url),
            status: dockView(tab.space.summary).line1,
            statusTone: tab.space.summary.error ? 'error' : actions.includes('resume') ? 'warning' : undefined,
            actions,
            giveBackDraft: tab.space.summary.control === 'USER_CONTROL' ? notes.draft(tab.space.summary.spaceId) : undefined,
            giveBackUnread: notes.hasUnread(tab.space.summary.spaceId),
            ...(tab.space.summary.control === 'USER_CONTROL' ? {
              giveBackPointers: notes.pointers(tab.space.summary.spaceId).map(({ id, description }) => ({ id, description })),
              ...picker.view(tab),
            } : {}),
            ...evidence.get(tab)?.data,
          } : null,
          traffic: traffic?.snapshot(detailId),
        };
        send(message);
      });
    }

    port.onDisconnect.addListener(disconnect);
    port.onMessage.addListener((request: PanelRequest | null) => {
      if (request?.type === 'watch' && !panels.has(refresh) &&
          Number.isSafeInteger(request.windowId) && request.windowId >= 0) {
        panelWindowId = request.windowId;
        panels.add(refresh);
        refresh();
      }
      if (!panels.has(refresh)) return;
      if (request?.type === 'give-back-draft') {
        const tab = watchedTab;
        if (tab && tab.tabId === request.tabId && !tab.lifetime.signal.aborted &&
            tab.space.summary.control === 'USER_CONTROL' && typeof request.text === 'string') {
          notes.edit(tab.space, request.text.slice(0, MAX_GIVE_BACK_NOTE_CHARS).toWellFormed());
          for (const update of panels) update();
        }
        return;
      }
      if (request?.type === 'network-detail' && watchedTab?.tabId === request.tabId &&
          Number.isSafeInteger(request.id) && request.id > 0) {
        detailId = request.id;
        refresh();
      }
      if (request?.type !== 'control' && request?.type !== 'evidence' && request?.type !== 'copy-report' &&
          request?.type !== 'give-back-pick' && request?.type !== 'give-back-cancel-pick' &&
          request?.type !== 'give-back-remove-pointer') return;
      void activeTab().then((tab) => {
        if (!panels.has(refresh) || !tab || tab.tabId !== request.tabId) return;
        if (request.type === 'control') {
          if (availableActions(tab).includes(request.action)) registry.personControl(tab.space, controlEvents[request.action]);
          return;
        }
        if (request.type === 'give-back-pick' || request.type === 'give-back-cancel-pick' ||
            request.type === 'give-back-remove-pointer') {
          if (tab.lifetime.signal.aborted || tab.space.summary.control !== 'USER_CONTROL') return;
          if (request.type === 'give-back-pick') picker.toggle(tab, port);
          else if (request.type === 'give-back-cancel-pick') picker.cancel(tab);
          else {
            notes.removePointer(tab.space.summary.spaceId, request.id);
            changed();
          }
          return;
        }
        const saved = evidence.get(tab);
        if (!saved) return;
        if (request.type === 'copy-report') {
          if (!saved.data.report || !Number.isSafeInteger(request.id)) return;
          cancelCopy();
          const requestId = crypto.randomUUID();
          copyId = requestId;
          copyTimer = setTimeout(cancelCopy, 30_000);
          copies.set(requestId, { tab, owner: saved.owner, send(chunk, done) {
            if (done) cancelCopy();
            send({ type: 'report-copy', tabId: tab.tabId, id: request.id, chunk, done });
          } });
          registry.emit(tab.space, { type: 'panel-report-copy', tabId: tab.tabId, requestId }, saved.owner);
          return;
        }
        const { action } = request;
        if ((action === 'save-report' && saved.data.report) || (action === 'stop-recording' && saved.data.recording)) {
          registry.emit(tab.space, { type: 'panel', tabId: tab.tabId, action }, saved.owner);
        }
      }).catch((error) => console.warn('Could not handle the Space panel request', error));
    });
  });

  return { changed, publish, copyChunk };
}
