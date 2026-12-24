import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { initialControl } from '../../shared/control.ts';
import type { AgentEvent, SpaceSummary } from '../../shared/protocol.ts';
import { Checkpoint } from '../../extension/src/background/checkpoint.ts';
import { DebuggerSessions } from '../../extension/src/background/debugger-sessions.ts';
import { failure } from '../../extension/src/background/failure.ts';
import { SpaceRegistry } from '../../extension/src/background/spaces.ts';
import type { Agent } from '../../extension/src/background/spaces.ts';

const agent: Agent = { t: 'agent', agentKey: 'owner', agentName: 'Agent', reconnectProof: 'proof', connected: true };
const summary: SpaceSummary = {
  ...initialControl(agent.agentKey), spaceId: 1, windowId: 2, groupId: null, name: 'Test',
  createdBy: 'agent', createdAt: 0, ownerName: agent.agentName, statusText: '', error: null,
  tabs: [], isolation: 'shared-profile',
};
const info: chrome.tabs.Tab = {
  id: 3, windowId: 2, index: 0, url: 'https://example.test/', active: true,
  pinned: false, highlighted: true, incognito: false, selected: true, discarded: false,
  autoDiscardable: true, groupId: -1, frozen: false, splitViewId: -1, lastAccessed: 0,
};

function event<Args extends unknown[]>() {
  const listeners: Array<(...args: Args) => void> = [];
  return {
    addListener: (listener: (...args: Args) => void) => listeners.push(listener),
    emit: (...args: Args) => { for (const listener of listeners) listener(...args); },
  };
}

function fixture(t: TestContext) {
  const idle = { addListener: () => {} };
  const calls: string[] = [];
  const events: AgentEvent[] = [];
  const tabs = {
    onCreated: idle, onAttached: idle, onDetached: idle, onRemoved: idle, onUpdated: idle, onActivated: idle,
    query: async () => [info], get: async () => info,
    remove: async () => { calls.push('tabs.remove'); },
    update: async (_tabId: number, { url }: { url: string }) => { calls.push(`tabs.update ${url}`); },
  };
  const webNavigation = {
    onCreatedNavigationTarget: idle,
    onBeforeNavigate: event<[{ tabId: number; frameId: number; url: string }]>(),
    onCommitted: event<[{ tabId: number; frameId: number; url: string }]>(),
    onErrorOccurred: idle,
  };
  const debuggerApi = {
    onDetach: event<[chrome.debugger.Debuggee, `${chrome.debugger.DetachReason}`]>(),
    onEvent: event<[chrome.debugger.DebuggerSession, string, object]>(),
    getTargets: async () => [],
    attach: async () => {},
    sendCommand: async (_target: chrome.debugger.DebuggerSession, method: string, _params?: object) => { calls.push(method); },
    detach: async () => { calls.push('debugger.detach'); },
  };
  let stored: Record<string, unknown> = {};
  const storage = {
    session: { get: async () => ({ spaceEpoch: 'epoch' }) },
    local: {
      setAccessLevel: async () => {},
      get: async () => stored,
      set: async (value: typeof stored) => { stored = structuredClone(value); },
    },
  };
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: { tabs, webNavigation, debugger: debuggerApi, storage,
      windows: { onRemoved: idle, get: async () => ({ tabs: [info] }) } },
  });
  t.after(() => Reflect.deleteProperty(globalThis, 'chrome'));
  const createRegistry = (changed = () => {}) => new SpaceRegistry({
    changed, send: (_owner, payload) => { events.push(payload); },
    detach: async () => {}, overlayChanged: () => {},
  });
  const registry = createRegistry();
  registry.updateAgent(agent);
  const space = registry.register({ ...summary }, info.windowId, agent.reconnectProof);
  const tab = registry.registerTab(space, info, 'agent', true);
  registry.finishRecovery();
  return { tabs, webNavigation, debuggerApi, calls, events, createRegistry, registry, space, tab };
}

for (const cause of ['takeover', 'deadline'] as const) {
  test(`closing a Space skips Chrome removal after ${cause} during tab reconciliation`, async (t) => {
    const { tabs, calls, registry, space } = fixture(t);
    const query = Promise.withResolvers<chrome.tabs.Tab[]>();
    tabs.query = () => query.promise;
    const deadline = new AbortController();
    const signal = AbortSignal.any([deadline.signal, space.commands.signal]);
    const closing = registry.close(space, agent, signal);
    if (cause === 'takeover') registry.personControl(space, { type: 'HUMAN_TAKEOVER' });
    else deadline.abort(failure('TIMEOUT', 'Command deadline elapsed.'));
    await assert.rejects(closing, { code: cause === 'takeover' ? 'USER_IN_CONTROL' : 'TIMEOUT' });
    query.resolve([info]);
    await query.promise;
    assert.deepEqual(calls, []);
  });
}

test('checkpoint recovery keeps a Person-held Space unavailable for Agent claim', async (t) => {
  const { createRegistry } = fixture(t);
  const registry = createRegistry(() => checkpoint.changed());
  const checkpoint = new Checkpoint(registry);
  await checkpoint.recover();
  registry.updateAgent(agent);
  const space = registry.register({ ...summary }, info.windowId, agent.reconnectProof);
  registry.registerTab(space, info, 'agent', true);
  registry.personControl(space, { type: 'HUMAN_TAKEOVER' });
  await new Promise((resolve) => setImmediate(resolve));

  const restored = createRegistry();
  await new Checkpoint(restored).recover();
  restored.updateAgent(agent);
  const recovered = restored.getSpace(summary.spaceId, agent);
  assert.equal(recovered.summary.control, 'USER_CONTROL');
  assert.equal(recovered.summary.owner, null);
  assert.throws(() => restored.apply(recovered, { type: 'AGENT_CLAIM', agent: agent.agentKey }, agent), {
    code: 'USER_IN_CONTROL',
  });
});

test('capability probes preserve enabled domains and clean up newly enabled domains', async (t) => {
  const { registry, tab, calls } = fixture(t);
  const sessions = new DebuggerSessions(registry);
  const signal = new AbortController().signal;
  await sessions.command(tab, 'Debugger.enable', {}, { signal });
  await sessions.command(tab, 'Log.enable', {}, { signal });

  calls.length = 0;
  const { domains } = await sessions.capabilities(tab, signal);
  assert.equal(domains.Debugger, true);
  assert.equal(domains.Log, true);
  assert.ok(!calls.some((method) => /^(Debugger|Log|Fetch)\.(enable|disable)$/.test(method)));
  assert.ok(calls.indexOf('DOMStorage.enable') >= 0);
  assert.ok(calls.indexOf('DOMStorage.disable') > calls.indexOf('DOMStorage.enable'));
});

test('Cancel on Chrome’s debugging bar takes over the Space', async (t) => {
  const { registry, tab, space, debuggerApi } = fixture(t);
  const sessions = new DebuggerSessions(registry);
  const { signal } = space.commands;
  await sessions.command(tab, 'Page.getFrameTree', {}, { signal });

  debuggerApi.onDetach.emit({ tabId: tab.tabId }, 'canceled_by_user');

  assert.equal(space.summary.control, 'USER_CONTROL');
  assert.equal(space.summary.userReason, 'takeover');
  assert.equal(signal.reason.code, 'USER_IN_CONTROL');
  assert.equal(space.summary.owner, agent.agentKey);
});

test('cleanup of the input gate never uses a later debugger attachment', async (t) => {
  const { registry, tab, space, calls } = fixture(t);
  const sessions = new DebuggerSessions(registry);
  const { signal } = space.commands;
  const reopen = (attachment: object | undefined) =>
    sessions.undoGate(tab, attachment, 'Input.setIgnoreInputEvents', { ignore: false }, signal);
  await sessions.gate(tab, 'Input.setIgnoreInputEvents', { ignore: true }, signal);
  const first = sessions.attachment(tab);
  await sessions.detach(tab.tabId, failure('DEBUGGER_DETACHED', 'The debugger went away.'));
  await sessions.gate(tab, 'Input.setIgnoreInputEvents', { ignore: true }, signal);
  calls.length = 0;
  await reopen(first);
  assert.deepEqual(calls, []);
  await reopen(sessions.attachment(tab));
  assert.deepEqual(calls, ['Input.setIgnoreInputEvents']);
});

test('a gate command that had to wait for a new debugger can still be refused before it goes out', async (t) => {
  const { registry, tab, space, calls, debuggerApi } = fixture(t);
  const sessions = new DebuggerSessions(registry);
  const { signal } = space.commands;
  await sessions.gate(tab, 'Input.setIgnoreInputEvents', { ignore: true }, signal);
  await sessions.detach(tab.tabId, failure('DEBUGGER_DETACHED', 'The debugger went away.'));
  const attached = Promise.withResolvers<void>();
  debuggerApi.attach = () => attached.promise;
  let expired = false;
  const step = sessions.gate(tab, 'Input.dispatchMouseEvent', {}, signal, undefined, () => {
    if (expired) throw failure('TIMEOUT', 'The input deadline passed.');
  });
  expired = true;
  attached.resolve();
  await assert.rejects(step, { code: 'TIMEOUT' });
  assert.ok(!calls.includes('Input.dispatchMouseEvent'));
});

test('a paused local navigation aborts the command and denies the request before blanking or detaching', async (t) => {
  const { registry, tab, debuggerApi, webNavigation, calls, events } = fixture(t);
  const sessions = new DebuggerSessions(registry);
  const signal = tab.localDocument.signal;
  await sessions.command(tab, 'Page.getFrameTree', {}, { signal });

  const started = Promise.withResolvers<void>();
  const result = Promise.withResolvers<void>();
  const denial = Promise.withResolvers<void>();
  const detach = Promise.withResolvers<void>();
  debuggerApi.detach = async () => { calls.push('debugger.detach'); detach.resolve(); };
  const send = debuggerApi.sendCommand;
  debuggerApi.sendCommand = async (target, method, params) => {
    await send(target, method, params);
    if (method === 'Runtime.evaluate') { started.resolve(); await result.promise; }
    if (method === 'Fetch.failRequest') {
      assert.deepEqual(params, { requestId: 'local-request', errorReason: 'BlockedByClient' });
      await denial.promise;
    }
  };

  const command = sessions.command(tab, 'Runtime.evaluate', { expression: 'true' }, { signal });
  const refused = assert.rejects(command, { code: 'LOCAL_FILE' });
  await started.promise;
  calls.length = 0;
  events.length = 0;
  const url = 'file:///fixture.html';
  webNavigation.onBeforeNavigate.emit({ tabId: tab.tabId, frameId: 0, url });
  debuggerApi.onEvent.emit({ tabId: tab.tabId }, 'Fetch.requestPaused', {
    resourceType: 'Document', requestId: 'local-request', request: { url },
  });
  debuggerApi.onEvent.emit({ tabId: tab.tabId }, 'Runtime.consoleAPICalled', {});
  assert.equal(signal.aborted, true);
  assert.deepEqual(calls, ['Fetch.failRequest']);
  assert.deepEqual(events, []);
  result.resolve();
  await refused;
  denial.resolve();
  await detach.promise;
  assert.deepEqual(calls, ['Fetch.failRequest', 'tabs.update about:blank', 'debugger.detach']);
});
