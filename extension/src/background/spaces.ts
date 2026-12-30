import { firstPageCommitted, getLastFocusedNormalWindow, pendingTabUrl } from '#extension-platform';
import { gate, initialControl, shieldActive, transition } from '../../../shared/control.ts';
import type { ControlEvent, ControlSnapshot, GateDecision } from '../../../shared/control.ts';
import { isLocalUrl, LOCAL_URL_MESSAGE } from '../../../shared/local-url.ts';
import type { AgentEvent, BrokerToExtension, SpaceSummary, TabSummary } from '../../../shared/protocol.ts';
import { assignReclaim, mayReclaim } from '../../../shared/reclaim.ts';
import { ProtocolFailure } from '../../../shared/protocol-error.ts';
import { failure, integer, string } from './failure.ts';
import { interruptible, SpaceQueue } from './space-queue.ts';
import { expireDormant, restoreSavedTabs } from './dormant.ts';
import type { SavedSpace, SavedTab } from './checkpoint-model.ts';
import { focusClient } from './focus-client.ts';
import type { GiveBackNotes } from './give-back-notes.ts';

export type Agent = Extract<BrokerToExtension, { t: 'agent' }>;
type AgentControl = Extract<ControlEvent, { agent: string }>;
type PersonControl = Exclude<ControlEvent, AgentControl>;

export interface SpaceTab {
  tabId: number;
  openedBy: TabSummary['openedBy'];
  managed: boolean;
  recording?: boolean;
  local: boolean;
  blockedLocal?: boolean;
  downloadStartedAt?: number;
  foreignFrameRemovedAt?: number;
  foreignFrames: EventTarget;
  info: chrome.tabs.Tab;
  space: Space;
  lifetime: AbortController;
  localDocument: AbortController;
}

export interface Space {
  summary: SpaceSummary;
  lastActivityAt?: number;
  windowId: number;
  tabs: Map<number, SpaceTab>;
  queue: SpaceQueue;
  controlChanges: EventTarget;
  commands: AbortController;
  ownerProof?: string;
  reclaim?: { agentKey: string; proof: string };
  recovered?: boolean;
  closing: boolean;
  closed?: ProtocolFailure;
}

function snapshotTab({ tabId, openedBy, managed, info, local }: SpaceTab): TabSummary {
  return {
    tabId, openedBy, managed, active: info.active,
    ...(local || isLocalUrl(info.url) || isLocalUrl(pendingTabUrl(info)) ? {} : { url: info.url, title: info.title }),
  };
}

function spaceName(value: unknown) {
  string(value, 'Space name');
  const name = value.trim();
  if (!name) throw failure('BAD_REQUEST', 'Space name must not be empty.');
  if (isLocalUrl(name)) throw failure('BAD_REQUEST', LOCAL_URL_MESSAGE);
  return Array.from(name).slice(0, 80).join('');
}

async function openWindow(url: string, focused = false) {
  if (!focused) await focusClient.quietBeforeWindow();
  const options = { url, focused, type: 'normal' } as const;
  const lastFocused = await getLastFocusedNormalWindow().catch(() => undefined);
  const bounds = lastFocused?.state !== 'minimized' && lastFocused?.width && lastFocused.height
    ? { width: lastFocused.width, height: lastFocused.height, left: lastFocused.left, top: lastFocused.top }
    : { width: 1440, height: 900 };
  try {
    return await chrome.windows.create({ ...options, ...bounds });
  } catch {
    return chrome.windows.create(options);
  }
}

async function waitForFirstCommit(tabId: number, url: string): Promise<chrome.tabs.Tab> {
  const { promise, resolve, reject } = Promise.withResolvers<chrome.tabs.Tab>();
  const inspect = (tab: chrome.tabs.Tab) => {
    if (firstPageCommitted(tab, url)) resolve(tab);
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

interface SpaceEffects {
  send: (agentKey: string, event: AgentEvent) => void;
  detach: (tabId: number, reason: ProtocolFailure) => Promise<void>;
  changed: () => void;
  /** A window of a Space closes, and not by an Agent. */
  windowClosing?: () => void;
  activityChanged?: () => void;
  giveBackNotes?: Pick<GiveBackNotes, 'sendDraft' | 'discard' | 'settling'>;
  overlayChanged: (tabId: number) => void;
}

export class SpaceRegistry {
  private readonly agents = new Map<string, Agent>();
  private readonly spaces = new Map<number, Space>();
  private readonly dormant = new Map<number, SavedSpace>();
  private readonly restoring = new Map<number, Promise<Space>>();
  private readonly creatingRestoreWindows = new Set<Promise<unknown>>();
  private readonly restoringWindows = new Set<number>();
  private readonly windows = new Map<number, Space>();
  private readonly tabs = new Map<number, SpaceTab>();
  private readonly closedSpaces = new Map<number, { error: ProtocolFailure; owner?: Agent }>();
  private readonly closedTabs = new Map<number, { error: ProtocolFailure; owner?: Agent }>();
  private readonly openingNames = new Set<string>();
  private readonly intentionalCloses = new Set<number>();
  private readonly lifecycle: (() => unknown)[] = [];
  private recovering = true;
  private readonly movingPopups = new Set<number>();
  private nextSpaceId = 0;
  private lost?: ProtocolFailure;

  private readonly effects: SpaceEffects;

  constructor(effects: SpaceEffects) {
    this.effects = effects;
    chrome.windows.onRemoved.addListener((id) => this.observe(() => {
      const space = this.windows.get(id);
      if (space && !space.closing) this.effects.windowClosing?.();
      if (space) this.end(space, space.closing ? 'the Agent' : 'the Person');
    }));
    chrome.tabs.onCreated.addListener((tab) => this.observe(() => {
      const entry = this.discover(tab);
      if (entry) return this.refreshTabOrder(entry.space);
    }));
    chrome.webNavigation.onCreatedNavigationTarget.addListener(({ sourceTabId, tabId }) => this.observe(() => {
      const opener = this.tabs.get(sourceTabId);
      if (!opener?.managed || opener.space.summary.control !== 'AGENT_CONTROL' || opener.space.closing) return;
      return this.joinPopup(opener, tabId);
    }));
    chrome.tabs.onAttached.addListener((id) => this.observe(async () => {
      const tab = await chrome.tabs.get(id).catch(() => undefined);
      const entry = tab && this.discover(tab);
      if (entry) await this.refreshTabOrder(entry.space);
    }));
    chrome.tabs.onMoved?.addListener((_id, { windowId }) => this.observe(() => {
      const space = this.windows.get(windowId);
      if (space) return this.refreshTabOrder(space);
    }));
    chrome.tabs.onDetached.addListener((id) => this.observe(() => this.removeTab(id, false)));
    chrome.tabs.onRemoved.addListener((id, info) => this.observe(() =>
      this.removeTab(id, true, info.isWindowClosing ? info.windowId : undefined)));
    chrome.tabs.onUpdated.addListener((id, _change, tab) => this.observe(() => {
      const entry = this.tabs.get(id) ?? this.discover(tab);
      if (entry) {
        if (entry.info.url !== tab.url || entry.info.title !== tab.title) entry.space.lastActivityAt = Date.now();
        entry.info = tab;
        this.effects.changed();
      }
    }));
    chrome.tabs.onActivated.addListener(({ tabId, windowId }) => this.observe(() => {
      const space = this.windows.get(windowId);
      if (!space) return;
      space.lastActivityAt = Date.now();
      for (const tab of space.tabs.values()) tab.info.active = tab.tabId === tabId;
      this.effects.changed();
    }));
  }

  private async refreshTabOrder(space: Space) {
    const tabs = await chrome.tabs.query({ windowId: space.windowId }).catch(() => []);
    if (space.closed) return;
    for (const { id, index } of tabs) {
      const tab = id === undefined ? undefined : space.tabs.get(id);
      if (tab) tab.info.index = index;
    }
    this.effects.changed();
  }

  private observe(fn: () => unknown) {
    if (this.recovering) this.lifecycle.push(fn);
    else void fn();
  }

  checkpointState() {
    return { nextSpaceId: this.nextSpaceId, spaces: this.spaces.values(), dormant: this.dormant.values() };
  }

  liveSpaces() { return this.spaces.values(); }

  liveSpace(id: number) { return this.spaces.get(id); }

  setRecording(tabId: number, recording: boolean) {
    const tab = this.tabs.get(tabId);
    if (tab) {
      tab.recording = recording;
      this.effects.overlayChanged(tabId);
    }
  }

  spaceInWindow(id: number) { return this.windows.get(id); }

  isSpaceWindow(id: number) { return this.windows.has(id) || this.restoringWindows.has(id); }

  async waitForRestoreWindowIds() {
    await Promise.allSettled(this.creatingRestoreWindows);
  }

  restoreCounter(id: unknown) {
    if (typeof id === 'number' && Number.isSafeInteger(id)) this.nextSpaceId = Math.max(this.nextSpaceId, id);
  }

  async finishRecovery() {
    while (this.lifecycle.length) {
      for (const fn of this.lifecycle.splice(0)) {
        try { await fn(); } catch (error) { console.warn('Space lifecycle recovery failed', error); }
      }
    }
    this.recovering = false;
  }

  adoptSaved(saved: SavedSpace, windowId: number, tabs: readonly chrome.tabs.Tab[], known: ReadonlyMap<number, SavedTab>) {
    const summary: SpaceSummary = {
      ...initialControl(), spaceId: saved.id, name: saved.name, windowId, groupId: null,
      createdBy: saved.createdBy, createdAt: saved.createdAt, ownerName: null, userReason: 'released',
      error: null, statusText: '', tabs: [], isolation: 'shared-profile',
    };
    const space = this.register(summary, windowId);
    space.recovered = true;
    if (saved.reclaim.agentKey && saved.reclaim.proof) {
      space.reclaim = { agentKey: saved.reclaim.agentKey, proof: saved.reclaim.proof };
    }
    for (const tab of tabs) {
      if (tab.id === undefined) continue;
      const prior = known.get(tab.id);
      this.registerTab(space, tab, prior?.openedBy ?? 'user', prior?.managed ?? false);
    }
    this.changed(space);
    return space;
  }

  saveDormant(saved: SavedSpace, now: number) {
    this.restoreCounter(saved.id);
    this.dormant.set(saved.id, { ...saved, windowId: null, dormantSince: saved.dormantSince ?? now });
    this.effects.changed();
  }

  expireSaved(now: number) {
    const keep = expireDormant([...this.dormant.values()], now);
    const ids = new Set(keep.map(({ id }) => id));
    for (const id of this.dormant.keys()) {
      if (!ids.has(id) && !this.restoring.has(id)) this.forgetSaved(id);
    }
  }

  listSaved() {
    this.expireSaved(Date.now());
    return [...this.dormant.values()].sort((a, b) => a.createdAt - b.createdAt)
      .map(({ id, name, tabs }) => ({ spaceId: id, name, tabCount: tabs.length }));
  }

  forgetSaved(id: number) {
    integer(id, 'spaceId');
    const saved = this.dormant.get(id);
    if (this.dormant.delete(id)) this.effects.changed();
    return saved;
  }

  async restoreSaved(id: number, focused: boolean) {
    integer(id, 'spaceId');
    this.expireSaved(Date.now());
    const saved = this.dormant.get(id);
    if (!saved) throw failure('SPACE_NOT_FOUND', `Saved Space ${id} was not found.`);
    const existing = this.restoring.get(id);
    if (existing) return existing;
    const opening = (async () => {
      if (!focused) await focusClient.quietBeforeWindow();
      const created = chrome.windows.create({ url: 'about:blank', focused, type: 'normal' }).then((window) => {
        if (window?.id === undefined) throw failure('INTERNAL', 'Chrome did not return the restored Space window.');
        const windowId = window.id;
        this.restoringWindows.add(windowId);
        return { ...window, id: windowId };
      }).finally(() => this.creatingRestoreWindows.delete(created));
      this.creatingRestoreWindows.add(created);
      const window = await created;
      try {
        const { tabs, known } = await restoreSavedTabs(saved, window);
        if (this.dormant.get(id) !== saved) {
          await chrome.windows.remove(window.id).catch(() => undefined);
          throw failure('SPACE_NOT_FOUND', `Saved Space ${id} was forgotten.`);
        }
        this.dormant.delete(id);
        return this.adoptSaved(saved, window.id, tabs, known);
      } finally {
        this.restoringWindows.delete(window.id);
      }
    })();
    this.restoring.set(id, opening);
    try {
      return await opening;
    } finally {
      this.restoring.delete(id);
    }
  }

  updateAgent(notice: Agent) {
    const { agentKey, connected } = notice;
    // Nothing can run any more, so no Agent gets back to a Space.
    if (connected && this.lost) return;
    const reconnectProof = connected ? notice.reconnectProof : this.agents.get(agentKey)?.reconnectProof;
    if (connected) this.agents.set(agentKey, notice);
    else this.agents.delete(agentKey);
    for (const space of this.spaces.values()) {
      if (space.summary.owner !== agentKey || space.ownerProof !== reconnectProof) continue;
      this.apply(space, { type: connected ? 'AGENT_RECONNECTED' : 'AGENT_DISCONNECTED', agent: agentKey }, notice);
    }
    if (connected) {
      for (const { id, reclaim } of this.dormant.values()) {
        if (mayReclaim(reclaim, agentKey, reconnectProof)) void this.restoreSaved(id, false).catch(() => undefined);
      }
    }
  }

  async claim(id: number, agent: Agent) {
    integer(id, 'spaceId');
    if (this.lost) throw this.lost;
    const saved = this.dormant.get(id);
    if (saved && !mayReclaim(saved.reclaim, agent.agentKey, agent.reconnectProof)) {
      throw failure('NOT_OWNER', 'Only the original Agent can reclaim this Space.');
    }
    const space = saved ? await this.restoreSaved(id, false) : this.getSpace(id, agent);
    return space.queue.executor.exclusive(async () => {
      const delivery = this.effects.giveBackNotes?.settling(id);
      if (delivery) await delivery;
      return this.apply(space, { type: 'AGENT_CLAIM', agent: agent.agentKey }, agent);
    });
  }

  async assign(id: number, agentKey: string) {
    integer(id, 'spaceId');
    string(agentKey, 'Agent key');
    if (this.lost) throw this.lost;
    const agent = this.requireAgent(agentKey);
    const reclaim = assignReclaim(this.spaces.get(id)?.reclaim ?? this.dormant.get(id)?.reclaim, agent);
    const space = this.dormant.has(id) ? await this.restoreSaved(id, true) : this.getSpace(id, agent);
    return space.queue.executor.exclusive(async () => {
      const delivery = this.effects.giveBackNotes?.settling(id);
      if (delivery) await delivery;
      if (space.closed) throw space.closed;
      if (this.agents.get(agentKey) !== agent) throw failure('UNAUTHORIZED', 'This Agent is disconnected.');
      if (shieldActive(space.summary)) throw failure('BAD_REQUEST', 'Take over the Space before assigning it.');
      const previousOwner = this.owner(space);
      const next = transition(space.summary, { type: 'HUMAN_ASSIGN', agent: agentKey });
      space.reclaim = reclaim;
      space.recovered = false;
      space.ownerProof = reclaim.proof;
      const replacing = previousOwner !== undefined && previousOwner !== agent;
      const note = this.effects.giveBackNotes?.sendDraft(id);
      const summary = this.commitControl(space, next, previousOwner, agent.agentName, previousOwner?.agentKey ?? agentKey, replacing);
      if (note) this.emit(space, { type: 'give-back-note-sent', spaceId: id, note }, agent);
      return summary;
    });
  }

  connectedAgents() {
    return [...this.agents.values()].map(({ agentKey, agentName }) => ({ agentKey, agentName }));
  }

  disconnectAgents() {
    for (const agent of this.agents.values()) this.updateAgent({ ...agent, connected: false });
  }

  /**
   * The Broker can no longer send anything to Firefox. No Agent can act until Firefox starts again, so each Space goes
   * back to the Person, who is told to restart it.
   */
  browserLost() {
    const message = 'browser-pact lost its connection to Firefox. Close and restart Firefox.';
    const reason = failure('EXTENSION_NOT_CONNECTED', message);
    this.lost = reason;
    const spaces = [...this.spaces.values()];
    for (const space of spaces.filter((space) => space.summary.owner !== null)) {
      space.commands.abort(reason);
      space.commands = new AbortController();
      space.queue.executor.cancelQueued(reason.code, reason.message);
    }
    this.disconnectAgents();
    for (const space of spaces) {
      space.summary.error = message;
      this.changed(space);
    }
  }

  requireAgent(agentKey: string): Agent {
    const agent = this.agents.get(agentKey);
    if (!agent) throw failure('UNAUTHORIZED', 'This Agent is disconnected.');
    return agent;
  }

  owner(space: Space) {
    const owner = space.summary.owner === null ? undefined : this.agents.get(space.summary.owner);
    return owner && space.summary.ownerConnected && space.ownerProof === owner.reconnectProof ? owner : undefined;
  }

  emit(space: Space, event: AgentEvent, expectedOwner = this.owner(space)) {
    const owner = this.owner(space);
    if (owner && owner === expectedOwner) this.effects.send(owner.agentKey, event);
  }

  snapshot(space: Space): SpaceSummary {
    return { ...space.summary, tabs: [...space.tabs.values()].sort((a, b) => a.info.index - b.info.index).map(snapshotTab) };
  }

  list(agent: Agent) {
    return { you: agent.agentKey, name: agent.agentName, spaces: [...this.spaces.values()].map((space) => this.snapshot(space)) };
  }

  getSpace(id: number, agent: Agent) {
    integer(id, 'spaceId');
    const space = this.spaces.get(id);
    if (space) return space;
    const closed = this.closedSpaces.get(id);
    if (closed?.owner?.agentKey === agent.agentKey && closed.owner.reconnectProof === agent.reconnectProof) throw closed.error;
    throw failure('SPACE_NOT_FOUND', `Space ${id} was not found. Use spaces_list.`);
  }

  byTab(id: number) { return this.tabs.get(id); }

  async getTab(id: number, agent: Agent) {
    integer(id, 'tabId');
    const tab = this.tabs.get(id);
    if (tab) return tab;
    const closed = this.closedTabs.get(id);
    if (closed?.owner?.agentKey === agent.agentKey && closed.owner.reconnectProof === agent.reconnectProof) throw closed.error;
    const info = await chrome.tabs.get(id).catch(() => undefined);
    if (!info) throw failure('TAB_NOT_FOUND', `Tab ${id} was not found. Use browser_tabs to list tabs.`);
    const discovered = this.discover(info);
    if (discovered) return discovered;
    throw failure('TAB_NOT_IN_SPACE', `Tab ${id} is not in a Space.`);
  }

  decision(space: Space, agent: Agent): GateDecision {
    if (space.closed) throw space.closed;
    const owner = this.owner(space);
    return gate(space.summary, owner === agent ? agent.agentKey : '');
  }

  requireOwner(space: Space, agent: Agent) {
    const decision = this.decision(space, agent);
    if (this.owner(space) !== agent && decision.kind === 'reject') {
      throw failure(decision.code, decision.message);
    }
  }

  private reserveName(name: string, except?: Space) {
    if (this.openingNames.has(name) || [...this.spaces.values()].some((space) => space !== except && space.summary.name === name)
      || [...this.dormant.values()].some((space) => space.name === name)) {
      throw failure('SPACE_NAME_IN_USE', `A Space named “${name}” already exists; use its spaceId or pick another name.`);
    }
  }

  async create(agent: Agent, args: { name: string; url?: string }) {
    const name = spaceName(args.name);
    if (args.url !== undefined) string(args.url, 'URL');
    if (isLocalUrl(args.url)) throw failure('BAD_REQUEST', LOCAL_URL_MESSAGE);
    return this.createSpace(name, args.url, agent);
  }

  createForPerson() {
    const names = new Set([
      ...this.openingNames,
      ...Array.from(this.spaces.values(), ({ summary }) => summary.name),
      ...Array.from(this.dormant.values(), ({ name }) => name),
    ]);
    let name = 'New Space';
    for (let number = 2; names.has(name); number++) name = `New Space ${number}`;
    return this.createSpace(name);
  }

  private async createSpace(name: string, url = 'about:blank', agent?: Agent) {
    this.reserveName(name);
    this.openingNames.add(name);
    try {
      const window = await openWindow(url, !agent).catch(() => {
        throw failure('BAD_REQUEST', 'Chrome did not open the Space. Check the URL and retry.');
      });
      const windowId = window?.id;
      const tab = window?.tabs?.[0];
      if (windowId === undefined || tab?.id === undefined) {
        throw failure('INTERNAL', 'Chrome did not return the Space window and tab.');
      }
      const live = agent && this.agents.get(agent.agentKey);
      const control = initialControl(agent?.agentKey);
      const createdBy = agent ? 'agent' : 'user';
      const summary: SpaceSummary = {
        ...(agent && (!live || live.reconnectProof !== agent.reconnectProof)
          ? transition(control, { type: 'AGENT_DISCONNECTED', agent: agent.agentKey }) : control),
        spaceId: ++this.nextSpaceId, name, windowId, groupId: null, createdBy,
        ownerName: agent?.agentName ?? null, statusText: agent ? 'Starting' : '', error: null, tabs: [],
        isolation: 'shared-profile', createdAt: Date.now(),
      };
      const space = this.register(summary, windowId, agent?.reconnectProof);
      const first = this.registerTab(space, tab, createdBy, !!agent);
      this.changed(space);
      const committed = await waitForFirstCommit(first.tabId, url);
      if (space.closed) throw space.closed;
      first.info = committed;
      this.effects.changed();
      return this.snapshot(space);
    } finally {
      this.openingNames.delete(name);
    }
  }

  register(summary: SpaceSummary, windowId: number, ownerProof?: string) {
    const space: Space = {
      summary, windowId, ownerProof, tabs: new Map(), queue: new SpaceQueue(), controlChanges: new EventTarget(),
      commands: new AbortController(), closing: false,
    };
    this.nextSpaceId = Math.max(this.nextSpaceId, summary.spaceId);
    this.spaces.set(summary.spaceId, space);
    this.windows.set(windowId, space);
    return space;
  }

  registerTab(space: Space, info: chrome.tabs.Tab, openedBy: TabSummary['openedBy'], managed: boolean) {
    const tabId = info.id!;
    const tab: SpaceTab = {
      tabId, space, openedBy, managed, info, lifetime: new AbortController(), localDocument: new AbortController(),
      local: isLocalUrl(info.url) || isLocalUrl(pendingTabUrl(info)),
      foreignFrames: new EventTarget(),
    };
    space.tabs.set(tabId, tab);
    this.tabs.set(tabId, tab);
    this.effects.overlayChanged(tabId);
    return tab;
  }

  private async joinPopup(opener: SpaceTab, tabId: number) {
    const { space } = opener;
    if (this.movingPopups.has(tabId)) return;
    this.movingPopups.add(tabId);
    try {
      const info = await chrome.tabs.get(tabId);
      if (space.closed || space.closing || space.summary.control !== 'AGENT_CONTROL') return;
      if (isLocalUrl(pendingTabUrl(info)) || isLocalUrl(info.url)) return;
      if (info.windowId !== space.windowId) {
        if (this.windows.has(info.windowId)) return;
        await chrome.tabs.move(tabId, { windowId: space.windowId, index: -1 });
      }
      const live = await chrome.tabs.get(tabId);
      if (space.closed || space.closing || live.windowId !== space.windowId) return;
      const existing = this.tabs.get(tabId) ?? this.registerTab(space, live, 'agent', true);
      existing.openedBy = 'agent';
      existing.managed = true;
      this.effects.changed();
    } catch {
      // The popup can close before Chrome finishes moving it.
    } finally {
      this.movingPopups.delete(tabId);
    }
  }

  private discover(info: chrome.tabs.Tab) {
    const space = this.windows.get(info.windowId);
    if (!space || info.id === undefined) return;
    const existing = this.tabs.get(info.id);
    if (existing?.space === space) return existing;
    const opener = info.openerTabId === undefined ? undefined : this.tabs.get(info.openerTabId);
    const chromePage = /^(?:chrome(?:-search)?:\/\/(?:newtab|new-tab-page)|about:newtab)/i;
    const agentPopup = opener?.space === space && opener.managed && space.summary.control === 'AGENT_CONTROL'
      && !chromePage.test(pendingTabUrl(info) ?? info.url ?? '');
    const tab = this.registerTab(space, info, agentPopup ? 'agent' : 'user', agentPopup);
    this.effects.changed();
    return tab;
  }

  async reconcile(space: Space) {
    const tabs = await chrome.tabs.query({ windowId: space.windowId });
    for (const tab of tabs) this.discover(tab);
    return tabs;
  }

  rename(space: Space, raw: string) {
    const name = spaceName(raw);
    this.reserveName(name, space);
    space.summary.name = name;
    this.changed(space);
    return this.snapshot(space);
  }

  changed(space: Space) {
    space.lastActivityAt = Date.now();
    this.effects.changed();
    for (const tabId of space.tabs.keys()) this.effects.overlayChanged(tabId);
    this.emit(space, { type: 'control', space: this.snapshot(space) });
  }

  recordActivity(space: Space) {
    space.lastActivityAt = Date.now();
    this.effects.activityChanged?.();
  }

  async mutate<T>(space: Space, agent: Agent, signal: AbortSignal, run: () => T | Promise<T>): Promise<T> {
    for (;;) {
      signal.throwIfAborted();
      const decision = this.decision(space, agent);
      if (decision.kind === 'run') return run();
      if (decision.kind === 'reject') throw failure(decision.code, decision.message);
      await new Promise<void>((resolve) => {
        const listener = new AbortController();
        const wake = () => {
          listener.abort();
          resolve();
        };
        space.controlChanges.addEventListener('change', wake, { once: true, signal: listener.signal });
        signal.addEventListener('abort', wake, { once: true, signal: listener.signal });
      });
    }
  }

  apply(space: Space, event: AgentControl, agent: Agent) {
    const previousOwner = this.owner(space);
    const { summary } = space;
    if (space.closed) throw space.closed;
    if (event.type === 'AGENT_CLAIM') {
      if (this.agents.get(agent.agentKey) !== agent) throw failure('UNAUTHORIZED', 'This Agent is disconnected.');
      if (space.recovered && !space.reclaim) {
        throw failure('USER_IN_CONTROL', 'This restored Space requires the Person to assign control.');
      }
      if ((space.reclaim && !mayReclaim(space.reclaim, agent.agentKey, agent.reconnectProof))
        || (summary.owner === agent.agentKey && space.ownerProof !== agent.reconnectProof)) {
        throw failure('NOT_OWNER', 'Only the Agent with the matching reconnect proof can reclaim this Space.');
      }
    } else if (event.type !== 'AGENT_RECONNECTED' && event.type !== 'AGENT_DISCONNECTED') {
      this.requireOwner(space, agent);
      if (event.type === 'AGENT_RELEASE' && summary.userReason === 'takeover') {
        const decision = gate(summary, agent.agentKey);
        if (decision.kind === 'reject') throw failure(decision.code, decision.message);
      }
    }
    const next = transition(summary, event);
    if (event.type === 'AGENT_CLAIM') {
      space.ownerProof = agent.reconnectProof;
      space.reclaim = undefined;
      space.recovered = false;
      summary.error = null;
    }
    if (event.type === 'AGENT_RELEASE') space.reclaim = undefined;
    const cancel = event.type === 'AGENT_RELEASE' || event.type === 'AGENT_HANDOFF' || event.type === 'AGENT_DISCONNECTED';
    return this.commitControl(space, next, previousOwner, agent.agentName, agent.agentKey, cancel);
  }

  personControl(space: Space, event: PersonControl) {
    if (space.closed) throw space.closed;
    if (this.lost && event.type === 'HUMAN_GIVE_BACK') return;
    const { summary } = space;
    const next = transition(summary, event);
    if (next === summary) return;
    const note = event.type === 'HUMAN_GIVE_BACK' ? this.effects.giveBackNotes?.sendDraft(summary.spaceId) : undefined;
    if (event.type === 'HUMAN_STOP') this.effects.giveBackNotes?.discard(summary.spaceId);
    focusClient.personStays(space.windowId);
    if (event.type === 'HUMAN_STOP' || event.type === 'HUMAN_TAKEOVER' || event.type === 'HUMAN_PAUSE') {
      space.reclaim = undefined;
    }
    this.commitControl(space, next, this.owner(space), summary.ownerName, summary.owner ?? '', event.type === 'HUMAN_STOP');
    if (note) this.emit(space, { type: 'give-back-note-sent', spaceId: summary.spaceId, note });
  }

  private commitControl(space: Space, next: ControlSnapshot, previousOwner: Agent | undefined,
      ownerName: string | null, agentKey: string, cancel: boolean) {
    const { summary } = space;
    const wasDriving = shieldActive(summary);
    Object.assign(summary, next);
    if (cancel || (wasDriving && !shieldActive(next))) {
      const decision = gate(next, agentKey);
      if (decision.kind === 'reject') {
        const reason = failure(decision.code, decision.message);
        space.commands.abort(reason);
        space.commands = new AbortController();
        space.queue.executor.cancelQueued(reason.code, reason.message);
        for (const tab of space.tabs.values()) void this.effects.detach(tab.tabId, reason);
      }
    }
    summary.ownerName = next.owner === null ? null : ownerName;
    if (next.owner === null) space.ownerProof = undefined;
    space.queue.executor.setPaused(next.control === 'AGENT_PAUSED');
    space.queue.executor.notify();
    space.controlChanges.dispatchEvent(new Event('change'));
    if (previousOwner && previousOwner !== this.owner(space)) {
      this.effects.send(previousOwner.agentKey, { type: 'control', space: this.snapshot(space) });
    }
    this.changed(space);
    return this.snapshot(space);
  }

  async close(space: Space, agent: Agent, signal: AbortSignal) {
    space.closing = true;
    try {
      const tabs = await interruptible(this.reconcile(space), signal);
      const userTabs = tabs.filter(({ id }) => id !== undefined && space.tabs.get(id)?.openedBy === 'user');
      await this.mutate(space, agent, signal, () => {
        // Chrome closes the window when its last tab goes away.
        const ids = tabs.flatMap(({ id }) => id !== undefined && space.tabs.get(id)?.openedBy === 'agent' ? [id] : []);
        if (ids.length) return chrome.tabs.remove(ids).catch(() => undefined);
      });
      if (space.closed) {
        if (signal.reason !== space.closed) signal.throwIfAborted();
        return { closed: true };
      }
      signal.throwIfAborted();
      if (userTabs.length) {
        await this.mutate(space, agent, signal, () => this.apply(space, { type: 'AGENT_RELEASE', agent: agent.agentKey }, agent));
        return { closed: false, released: true, keptUserTabs: userTabs.map(({ id }) => id), note: 'The Space was released to keep the Person’s tabs open.' };
      }
      const remaining = await chrome.tabs.query({ windowId: space.windowId }).catch(() => []);
      if (signal.reason !== space.closed) signal.throwIfAborted();
      if (remaining.length) {
        if (remaining.some((tab) => this.discover(tab)?.openedBy === 'user')) {
          await this.mutate(space, agent, signal, () => this.apply(space, { type: 'AGENT_RELEASE', agent: agent.agentKey }, agent));
          return { closed: false, released: true, keptUserTabs: remaining.filter(({ id }) => id !== undefined && space.tabs.get(id)?.openedBy === 'user').map(({ id }) => id), note: 'The Space was released to keep the Person’s tabs open.' };
        }
        return { closed: false, released: false, openTabs: remaining.map(({ id }) => id), note: 'Chrome kept tabs open. Check for a prompt in the Space.' };
      }
      this.end(space, 'the Agent');
      return { closed: true };
    } finally {
      space.closing = false;
    }
  }

  async closeForPerson(space: Space) {
    this.personControl(space, { type: 'HUMAN_STOP' });
    await chrome.windows.remove(space.windowId);
    this.end(space, 'the Person');
  }

  async closeTab(tab: SpaceTab) {
    const { tabId } = tab;
    this.intentionalCloses.add(tabId);
    try {
      await chrome.tabs.remove(tabId);
      if (this.tabs.has(tabId) && !await chrome.tabs.get(tabId).catch(() => undefined)) this.removeTab(tabId, true);
    } finally {
      this.intentionalCloses.delete(tabId);
    }
  }

  private removeTab(id: number, closed: boolean, closingWindowId?: number) {
    const tab = this.tabs.get(id);
    if (!tab) return;
    const { space } = tab;
    const byAgent = space.closing || this.intentionalCloses.has(id);
    if (!byAgent && closingWindowId !== undefined) this.effects.windowClosing?.();
    const lastAgentTab = closed && !byAgent && tab.openedBy === 'agent'
      && ![...space.tabs.values()].some((entry) => entry !== tab && entry.openedBy === 'agent');
    const downloaded = tab.downloadStartedAt !== undefined && performance.now() - tab.downloadStartedAt < 5_000;
    const reason = closed
      ? failure('TAB_CLOSED', byAgent ? `The Agent closed tab ${id}.`
        : downloaded ? `Tab ${id} closed after starting a download. Use browser_downloads to find the file.`
        : `Tab ${id} closed. Use browser_tabs to list the remaining tabs.`)
      : failure('TAB_NOT_IN_SPACE', `Tab ${id} moved out of its Space.`);
    if (closed) {
      this.closedTabs.set(id, { error: reason, owner: this.owner(space) });
      const spaceClosing = lastAgentTab || closingWindowId === space.windowId;
      this.emit(space, { type: 'tab-closed', tabId: id, spaceId: space.summary.spaceId,
        code: spaceClosing ? 'SPACE_CLOSED' : reason.code,
        reason: spaceClosing ? `The Space was closed by ${byAgent ? 'the Agent' : 'the Person'}.` : reason.message });
    } else {
      this.emit(space, { type: 'tab-removed', tabId: id, spaceId: space.summary.spaceId, reason: reason.message });
    }
    this.forgetTab(tab, reason);
    if (lastAgentTab) this.end(space, 'the Person');
    this.effects.changed();
    if (!space.closed) return this.refreshTabOrder(space);
  }

  private forgetTab(tab: SpaceTab, reason: ProtocolFailure) {
    tab.lifetime.abort(reason);
    void this.effects.detach(tab.tabId, reason);
    tab.space.tabs.delete(tab.tabId);
    this.tabs.delete(tab.tabId);
    this.effects.overlayChanged(tab.tabId);
  }

  private end(space: Space, by: string) {
    if (space.closed) return;
    const reason = failure('SPACE_CLOSED', `The Space was closed by ${by}.`);
    space.closed = reason;
    this.effects.giveBackNotes?.discard(space.summary.spaceId);
    space.commands.abort(reason);
    this.closedSpaces.set(space.summary.spaceId, { error: reason, owner: this.owner(space) });
    this.emit(space, { type: 'space-closed', spaceId: space.summary.spaceId, reason: reason.message });
    space.queue.executor.cancelQueued(reason.code, reason.message);
    for (const tab of space.tabs.values()) this.forgetTab(tab, failure('TAB_CLOSED', reason.message));
    this.spaces.delete(space.summary.spaceId);
    this.windows.delete(space.windowId);
    this.effects.changed();
  }
}
