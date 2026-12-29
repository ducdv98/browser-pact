import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { dockView } from '../../extension/src/dock.ts';
import { SpaceRegistry } from '../../extension/src/background/spaces.ts';
import type { Agent } from '../../extension/src/background/spaces.ts';
import { initialControl } from '../../shared/control.ts';
import { PROTOCOL_VERSION } from '../../shared/protocol.ts';
import type { SpaceSummary } from '../../shared/protocol.ts';
import { nativePeer, temporaryHome } from './broker-wire.ts';
import { brokerControl, launch, linux, nativeEntry } from './firefox-fixture.ts';

test('after the Session holder is lost no Space can go back to an Agent, and every Space says to restart', async (t) => {
  const idle = { addListener: () => {} };
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      windows: { onRemoved: idle },
      tabs: { onCreated: idle, onAttached: idle, onDetached: idle, onRemoved: idle, onUpdated: idle, onActivated: idle },
      webNavigation: { onCreatedNavigationTarget: idle },
    },
  });
  t.after(() => Reflect.deleteProperty(globalThis, 'chrome'));
  const registry = new SpaceRegistry({ send: () => {}, detach: async () => {}, changed: () => {}, overlayChanged: () => {} });
  const agent: Agent = { t: 'agent', agentKey: 'owner', agentName: 'Agent', reconnectProof: 'proof', connected: true };
  registry.updateAgent(agent);
  const space = (spaceId: number, owner: string | null) => registry.register({
    ...initialControl(owner), spaceId, windowId: spaceId + 10, groupId: null, name: `Space ${spaceId}`, createdBy: 'agent',
    createdAt: 0, ownerName: null, statusText: '', error: null, tabs: [], isolation: 'shared-profile',
  } satisfies SpaceSummary, spaceId + 10, owner ? agent.reconnectProof : undefined);
  const taken = space(1, agent.agentKey);
  const free = space(2, null);
  registry.personControl(taken, { type: 'HUMAN_TAKEOVER' });

  registry.browserLost();
  for (const { summary } of [taken, free]) assert.match(summary.error!, /restart Firefox/);
  registry.updateAgent(agent);
  assert.equal(taken.summary.ownerConnected, false);
  registry.personControl(taken, { type: 'HUMAN_GIVE_BACK' });
  assert.equal(taken.summary.control, 'USER_CONTROL');
  await assert.rejects(registry.claim(2, agent), /restart Firefox/);
  await assert.rejects(registry.assign(2, agent.agentKey), /restart Firefox/);
  assert.equal(free.summary.control, 'USER_CONTROL');
});

test('the Dock of a Space tells the Person to restart Firefox once the Session holder is lost', (t) => {
  const idle = { addListener: () => {} };
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      windows: { onRemoved: idle },
      tabs: { onCreated: idle, onAttached: idle, onDetached: idle, onRemoved: idle, onUpdated: idle, onActivated: idle },
      webNavigation: { onCreatedNavigationTarget: idle },
    },
  });
  t.after(() => Reflect.deleteProperty(globalThis, 'chrome'));
  const summary: SpaceSummary = {
    ...initialControl(null), spaceId: 1, windowId: 2, groupId: null, name: 'Space', createdBy: 'agent', createdAt: 0,
    ownerName: null, statusText: '', error: null, tabs: [], isolation: 'shared-profile',
  };
  const registry = new SpaceRegistry({ send: () => {}, detach: async () => {}, changed: () => {}, overlayChanged: () => {} });
  const space = registry.register(summary, 2);

  registry.browserLost();
  const shown = dockView(space.summary);
  assert.equal(shown.line2, 'browser-pact lost its connection to Firefox. Close and restart Firefox.');
  assert.equal(shown.canTuck, false);
});

test('a Broker that cannot reach the Session holder tells the extension that Firefox is lost', linux, async (t) => {
  const state = temporaryHome(t);
  const control = await brokerControl(state);
  const connected = control.next();
  const broker = launch(state, nativeEntry, {
    BROWSER_PACT_FIREFOX_HOLDER_SECRET: '0'.repeat(64), TEST_FIREFOX_BROKER_SOCKET: control.path,
  }, true);
  const extension = nativePeer(broker.child.stdout, broker.child.stdin);
  await (await connected).receive('started');
  await delay(100);
  extension.send({ t: 'ready', extensionVersion: '0.0.0', protocol: PROTOCOL_VERSION, layout: 'dev' });
  await extension.receive('firefox.lost');
  broker.child.stdin.end();
});
