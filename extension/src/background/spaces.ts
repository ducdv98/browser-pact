import { initialControl, transition } from '../../../shared/control.ts';
import { isLocalUrl, LOCAL_URL_MESSAGE } from '../../../shared/local-url.ts';
import { ProtocolFailure } from '../../../shared/protocol-error.ts';
import type { BrokerToExtension, SpaceSummary, TabSummary } from '../../../shared/protocol.ts';

type AgentNotice = Extract<BrokerToExtension, { t: 'agent' }>;

interface Space {
  summary: SpaceSummary;
  ownerProof?: string;
}

function tabSummary(tab: chrome.tabs.Tab, tabId: number): TabSummary {
  const local = isLocalUrl(tab.url) || isLocalUrl(tab.pendingUrl);
  return {
    tabId, openedBy: 'agent', managed: true, active: tab.active,
    url: local ? undefined : tab.url,
    title: local ? undefined : tab.title,
  };
}

async function openWindow(url: string) {
  const options = { url, focused: false, type: 'normal' } as const;
  const lastFocused = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => undefined);
  const bounds = lastFocused?.state !== 'minimized' && lastFocused?.width && lastFocused.height
    ? { width: lastFocused.width, height: lastFocused.height, left: lastFocused.left, top: lastFocused.top }
    : { width: 1440, height: 900 };
  try {
    return await chrome.windows.create({ ...options, ...bounds });
  } catch {
    return chrome.windows.create(options);
  }
}

async function waitForFirstCommit(tabId: number): Promise<chrome.tabs.Tab> {
  const { promise, resolve, reject } = Promise.withResolvers<chrome.tabs.Tab>();
  const inspect = (tab: chrome.tabs.Tab) => {
    if (tab.url && !tab.pendingUrl) resolve(tab);
  };
  const updated: Parameters<typeof chrome.tabs.onUpdated.addListener>[0] = (id, _change, tab) => {
    if (id === tabId) inspect(tab);
  };
  const removed = (id: number) => {
    if (id === tabId) reject(new ProtocolFailure({ code: 'SPACE_CLOSED', message: 'The Space was closed.' }));
  };
  chrome.tabs.onUpdated.addListener(updated);
  chrome.tabs.onRemoved.addListener(removed);
  const timer = setTimeout(() => reject(new ProtocolFailure({
    code: 'TIMEOUT', message: 'The Space opened, but its first page did not commit. Use spaces_list to check it.',
  })), 45_000);
  void chrome.tabs.get(tabId).then(inspect, () => removed(tabId));
  try {
    return await promise;
  } finally {
    clearTimeout(timer);
    chrome.tabs.onUpdated.removeListener(updated);
    chrome.tabs.onRemoved.removeListener(removed);
  }
}

export class SpaceRegistry {
  private readonly agents = new Map<string, AgentNotice>();
  private readonly spaces = new Map<number, Space>();
  private readonly openingNames = new Set<string>();
  private nextSpaceId = 0;

  constructor() {
    chrome.windows.onRemoved.addListener((windowId) => this.spaces.delete(windowId));
    chrome.tabs.onRemoved.addListener((tabId, { windowId }) => {
      if (this.spaces.get(windowId)?.summary.tabs[0].tabId === tabId) this.spaces.delete(windowId);
    });
    chrome.tabs.onUpdated.addListener((tabId, _change, tab) => {
      const space = this.spaces.get(tab.windowId);
      if (space?.summary.tabs[0].tabId === tabId) space.summary.tabs[0] = tabSummary(tab, tabId);
    });
  }

  updateAgent(notice: AgentNotice) {
    const { agentKey, connected, reconnectProof } = notice;
    if (connected) this.agents.set(agentKey, notice);
    else this.agents.delete(agentKey);
    for (const { summary, ownerProof } of this.spaces.values()) {
      if (summary.owner !== agentKey) continue;
      if (connected && (!reconnectProof || ownerProof !== reconnectProof)) continue;
      Object.assign(summary, transition(summary, {
        type: connected ? 'AGENT_RECONNECTED' : 'AGENT_DISCONNECTED', agent: agentKey,
      }));
      if (connected) summary.ownerName = notice.agentName;
    }
  }

  disconnectAgents() {
    for (const agent of this.agents.values()) this.updateAgent({ ...agent, connected: false });
  }

  requireAgent(agentKey: string): AgentNotice {
    const agent = this.agents.get(agentKey);
    if (!agent) throw new ProtocolFailure({ code: 'UNAUTHORIZED', message: 'This Agent is disconnected.' });
    return agent;
  }

  list(agent: AgentNotice) {
    return { you: agent.agentKey, name: agent.agentName, spaces: Array.from(this.spaces.values(), ({ summary }) => summary) };
  }

  async create(agent: AgentNotice, args: { name: string; url?: string }) {
    if (typeof args.name !== 'string' || (args.url !== undefined && typeof args.url !== 'string')) {
      throw new ProtocolFailure({ code: 'BAD_REQUEST', message: 'Pass a Space name and an optional URL.' });
    }
    const name = Array.from(args.name.trim()).slice(0, 80).join('');
    if (!name) throw new ProtocolFailure({ code: 'BAD_REQUEST', message: 'Space name must not be empty.' });
    if (isLocalUrl(args.url)) throw new ProtocolFailure({ code: 'BAD_REQUEST', message: LOCAL_URL_MESSAGE });
    if (this.openingNames.has(name) || Array.from(this.spaces.values()).some(({ summary }) => summary.name === name)) {
      throw new ProtocolFailure({
        code: 'SPACE_NAME_IN_USE',
        message: `A Space named “${name}” already exists; use its spaceId or pick another name.`,
      });
    }

    this.openingNames.add(name);
    try {
      const window = await openWindow(args.url ?? 'about:blank');
      const windowId = window?.id;
      const tab = window?.tabs?.[0];
      if (windowId === undefined || tab?.id === undefined) {
        throw new ProtocolFailure({ code: 'INTERNAL', message: 'Chrome did not return the Space window and tab.' });
      }
      const { agentKey, reconnectProof } = agent;
      const live = this.agents.get(agentKey);
      const connected = live === agent || (reconnectProof !== undefined && live?.reconnectProof === reconnectProof);
      const control = initialControl(agentKey);
      const summary: SpaceSummary = {
        ...(connected ? control : transition(control, { type: 'AGENT_DISCONNECTED', agent: agentKey })),
        spaceId: ++this.nextSpaceId, name, windowId, groupId: null, createdBy: 'agent',
        ownerName: connected && live ? live.agentName : agent.agentName,
        statusText: 'Starting', error: null, tabs: [tabSummary(tab, tab.id)],
        isolation: 'shared-profile', createdAt: Date.now(),
      };
      this.spaces.set(windowId, { summary, ownerProof: reconnectProof });
      const committed = await waitForFirstCommit(tab.id).catch((error: unknown) => {
        if (error instanceof ProtocolFailure && error.code === 'SPACE_CLOSED') {
          this.spaces.delete(windowId);
        }
        throw error;
      });
      summary.tabs[0] = tabSummary(committed, tab.id);
      return summary;
    } finally {
      this.openingNames.delete(name);
    }
  }
}
