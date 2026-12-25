import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import type { BrokerClient } from '../../mcp/broker-client.ts';
import { Engine } from '../../mcp/engine.ts';
import { emulationCommands, matchRule, mergeEmulation } from '../../mcp/emulation.ts';

test('a device preset sets the view and explicit options override it', () => {
  const phone = mergeEmulation(undefined, { device: 'iPhone 15', colorScheme: 'dark' });
  assert.deepEqual([phone.width, phone.height, phone.deviceScaleFactor, phone.touch], [393, 852, 3, true]);
  assert.match(phone.userAgent ?? '', /iPhone/);
  const desktop = mergeEmulation(phone, { device: 'Desktop 1440' });
  assert.equal(desktop.userAgent, undefined);
  assert.equal(mergeEmulation(phone, { touch: false }).touch, false);
  assert.throws(() => mergeEmulation(undefined, { device: 'Nokia' }), /Unknown device/);
});

test('width and height without touch take touch from mobile', () => {
  assert.equal(mergeEmulation(undefined, { width: 300, height: 400, mobile: true }).touch, true);
});

test('no emulation resets every override and rules match URL globs', () => {
  assert.ok(emulationCommands(undefined).some(({ method }) => method === 'Emulation.clearDeviceMetricsOverride'));
  const rule = { id: 'rule-1', urlPattern: '*/order-api?*' };
  assert.equal(matchRule([rule], 'http://shop.example/order-api?source=frame'), rule);
  assert.equal(matchRule([rule], 'http://shop.example/other'), undefined);
});

function engineWithControl() {
  const chrome = { control: true, sent: [] as string[] };
  const broker = Object.assign(new EventEmitter(), {
    request: async (_op: string, { method, params }: { method: string; params: { userAgent?: string } }) => {
      if (!chrome.control) throw Object.assign(new Error('The human has control.'), { code: 'USER_IN_CONTROL' });
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'top', loaderId: 'document' } } };
      if (/^(Emulation|Network\.emulate|Fetch)/.test(method)) chrome.sent.push(method === 'Emulation.setUserAgentOverride' ? `agent ${params.userAgent}` : method);
      return {};
    },
  });
  const engine = new Engine(broker as unknown as BrokerClient);
  return { chrome, engine };
}

test('a change of emulation or interception that the browser refused changes nothing', async () => {
  const { chrome, engine } = engineWithControl();
  const state = await engine.ensureTab(1);
  await engine.changeSettings(state, () => ({ emulation: { userAgent: 'Phone' }, rules: [{ id: 'rule-1', urlPattern: '*' }] }));

  // The Person has taken over, and the engine has not heard of it yet.
  chrome.control = false;
  await assert.rejects(engine.changeSettings(state, () => ({ emulation: undefined })), { code: 'USER_IN_CONTROL' });
  await assert.rejects(engine.changeSettings(state, () => ({ rules: [] })), { code: 'USER_IN_CONTROL' });

  chrome.control = true;
  chrome.sent.length = 0;
  await engine.reapply(state);
  assert.ok(chrome.sent.includes('agent Phone'), 'Give back should restore the emulation');
  assert.ok(chrome.sent.includes('Fetch.enable'), 'Give back should restore the interception');
});

test('a change waits until the emulation of before is back', async () => {
  const { chrome, engine } = engineWithControl();
  const state = await engine.ensureTab(1);
  await engine.changeSettings(state, () => ({ emulation: { userAgent: 'Before' } }));
  chrome.sent.length = 0;
  await Promise.all([engine.reapply(state), engine.changeSettings(state, () => ({ emulation: { userAgent: 'After' } }))]);
  assert.deepEqual(chrome.sent.filter((sent) => sent.startsWith('agent')), ['agent Before', 'agent After']);
  const last = chrome.sent.indexOf('agent After');
  assert.ok(chrome.sent.indexOf('Network.emulateNetworkConditions') < last, 'The two should not mix');
});
