import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { Capture } from '../../extension/src/background/capture.ts';
import { Checkpoint } from '../../extension/src/background/checkpoint.ts';
import type { SavedSpace } from '../../extension/src/background/checkpoint-model.ts';
import { DebuggerSessions } from '../../extension/src/background/debugger-sessions.ts';
import { OverlayChannel } from '../../extension/src/background/overlay-channel.ts';
import { registerOverviewApi } from '../../extension/src/background/overview-api.ts';
import { SpaceRegistry } from '../../extension/src/background/spaces.ts';
import { dockVisibility } from '../../extension/src/dock.ts';

const info = { id: 2, windowId: 3, url: 'https://example.test/page', active: true, index: 0 } as chrome.tabs.Tab;
const saved: SavedSpace = {
  id: 1, name: 'Recovery', windowId: info.windowId, createdAt: 0, createdBy: 'agent',
  reclaim: { agentKey: null, proof: null },
  tabs: [{ tabId: info.id!, openedBy: 'agent', managed: true, url: info.url!, active: true }],
};

function fixture(t: TestContext) {
  const idle = { addListener() {} };
  let onDetach: Parameters<typeof chrome.debugger.onDetach.addListener>[0];
  let onMessage: Parameters<typeof chrome.runtime.onMessage.addListener>[0];
  const api = {
    debugger: {
      onDetach: { addListener(listener: typeof onDetach) { onDetach = listener; } },
      onEvent: idle,
      getTargets: async () => [],
      attach: t.mock.fn(async () => {}),
      detach: async () => {},
    },
    runtime: { id: 'test', onMessage: { addListener(listener: typeof onMessage) { onMessage = listener; } } },
    tabs: {
      onCreated: idle, onAttached: idle, onDetached: idle, onRemoved: idle, onUpdated: idle, onActivated: idle,
      get: async () => info,
    },
    webNavigation: { onCreatedNavigationTarget: idle, onBeforeNavigate: idle, onCommitted: idle, onErrorOccurred: idle },
    windows: { onRemoved: idle, get: async () => ({ tabs: [info] }) },
    storage: {
      session: { get: async () => ({}), set: t.mock.fn(async (_value: object) => {}) },
      local: {
        setAccessLevel: async () => {},
        get: async () => ({ spaceCheckpoint: { version: 1, epoch: 'previous', nextSpaceId: 1, spaces: [saved] } }),
        set: async (_value: object) => {},
      },
    },
  };
  Object.defineProperty(globalThis, 'chrome', { configurable: true, value: api });
  t.after(() => Reflect.deleteProperty(globalThis, 'chrome'));
  const registry = new SpaceRegistry({
    changed: () => checkpoint.changed(), send() {}, detach: async () => {}, overlayChanged() {},
  });
  const checkpoint = new Checkpoint(registry);
  const sessions = new DebuggerSessions(registry);
  return {
    api, registry, checkpoint, sessions,
    cancelPreview: () => onDetach({ tabId: info.id }, 'canceled_by_user' as chrome.debugger.DetachReason),
    forget() {
      return new Promise<{ ok: boolean; code?: string }>((resolve) => onMessage(
        { type: 'overview-action', action: 'forget', spaceId: saved.id }, { id: 'test', url: 'chrome-extension://test/overview.html' }, resolve,
      ));
    },
  };
}

test('Take over invalidates a preview waiting for its tab lookup', async (t) => {
  const { api, registry, checkpoint, sessions } = fixture(t);
  await checkpoint.recover();
  const space = registry.liveSpace(saved.id)!;
  registry.updateAgent({ t: 'agent', agentKey: 'test-agent', agentName: 'Test', connected: true, reconnectProof: 'proof' });
  await registry.assign(saved.id, 'test-agent');
  const lookup = Promise.withResolvers<chrome.tabs.Tab>();
  api.tabs.get = () => lookup.promise;
  const tab = registry.byTab(info.id!)!;
  const capture = new Capture(sessions, new OverlayChannel());
  const preview = capture.preview(tab, true);
  registry.personControl(space, { type: 'HUMAN_TAKEOVER' });
  lookup.resolve(info);
  await assert.rejects(preview, { code: 'USER_IN_CONTROL' });
  assert.equal(await capture.preview(tab, false), null);
  assert.equal(api.debugger.attach.mock.callCount(), 0);
  await checkpoint.flush();
});

test('cancelling a temporary preview on an unmanaged tab takes over its Space', async (t) => {
  const { api, registry, checkpoint, sessions, cancelPreview } = fixture(t);
  await checkpoint.recover();
  const space = registry.liveSpace(saved.id)!;
  registry.updateAgent({ t: 'agent', agentKey: 'test-agent', agentName: 'Test', connected: true, reconnectProof: 'proof' });
  await registry.assign(saved.id, 'test-agent');
  const tab = registry.byTab(info.id!)!;
  tab.managed = false;
  await sessions.withPreview(tab, space.commands.signal, async () => cancelPreview());
  assert.equal(api.debugger.attach.mock.callCount(), 1);
  assert.equal(space.summary.userReason, 'takeover');
  await checkpoint.flush();
});

test('Forget reports a checkpoint write failure and can retry it', async (t) => {
  const { api, checkpoint, registry, forget } = fixture(t);
  api.storage.local.get = async () => ({
    spaceCheckpoint: { version: 1, epoch: 'previous', nextSpaceId: 1, spaces: [{ ...saved, windowId: null }] },
  });
  const recovered = checkpoint.recover();
  registerOverviewApi(registry, checkpoint, recovered);
  await recovered;
  api.storage.local.set = async () => { throw new Error('Storage unavailable'); };
  const failed = await forget();
  assert.equal(failed.ok, false);
  assert.equal(failed.code, 'INTERNAL');
  assert.deepEqual(registry.listSaved().map(({ spaceId }) => spaceId), [saved.id]);
  api.storage.local.set = async () => {};
  assert.deepEqual(await forget(), { ok: true });
});

test('an interrupted reload leaves the epoch unpublished until the recovered checkpoint is saved', async (t) => {
  const { api, registry, checkpoint } = fixture(t);
  const started = Promise.withResolvers<void>();
  const write = Promise.withResolvers<void>();
  api.storage.local.set = async () => { started.resolve(); await write.promise; };
  const recovering = checkpoint.recover();
  await started.promise;
  assert.equal(registry.liveSpace(saved.id)?.windowId, info.windowId);
  assert.equal(api.storage.session.set.mock.callCount(), 0);
  write.resolve();
  await recovering;
  assert.deepEqual(api.storage.session.set.mock.calls[0].arguments, [{ spaceEpoch: 'previous' }]);
});

test('a recording hides the Dock until a brief reveal shows the REC mark', () => {
  assert.deepEqual(dockVisibility(false, false), { hidden: false, recordingMark: false });
  assert.deepEqual(dockVisibility(true, false), { hidden: true, recordingMark: false });
  assert.deepEqual(dockVisibility(true, true), { hidden: false, recordingMark: true });
});
