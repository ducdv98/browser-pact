import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import type { BrokerClient } from '../../mcp/broker-client.ts';
import { Engine } from '../../mcp/engine.ts';
import { ProtocolFailure } from '../../shared/protocol-error.ts';
import type { ErrorCode } from '../../shared/protocol.ts';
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
  const chrome = {
    control: true, sent: [] as string[],
    /** Runs before Chrome takes a command, and can refuse it. */
    before: (_method: string, _sessionId?: string): unknown => undefined,
  };
  const broker = Object.assign(new EventEmitter(), {
    request: async (_op: string, { method, params, sessionId }: { method: string; params: { userAgent?: string; responseCode?: number }; sessionId?: string }) => {
      await chrome.before(method, sessionId);
      if (!chrome.control) throw Object.assign(new Error('The human has control.'), { code: 'USER_IN_CONTROL' });
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'top', loaderId: 'document' } } };
      if (method === 'Fetch.fulfillRequest') chrome.sent.push(`answer ${params.responseCode}`);
      else if (/^(Emulation|Network\.emulate|Fetch)/.test(method)) chrome.sent.push(method === 'Emulation.setUserAgentOverride' ? `agent ${params.userAgent}` : method);
      return {};
    },
  });
  const engine = new Engine(broker as unknown as BrokerClient);
  const tell = (method: string, params: object) => broker.emit('event', { type: 'cdp', tabId: 1, method, params });
  return { chrome, engine, tell };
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

test('a refused change takes the size back that the emulation of before does not have', async () => {
  const { chrome, engine } = engineWithControl();
  const state = await engine.ensureTab(1);
  await engine.changeSettings(state, () => ({ emulation: { colorScheme: 'dark' } }));
  chrome.sent.length = 0;
  chrome.before = (method) => {
    if (method !== 'Emulation.setTouchEmulationEnabled') return;
    chrome.before = () => undefined;
    throw new Error('Chrome refused it.');
  };
  await assert.rejects(engine.changeSettings(state, () => ({ emulation: { width: 393, height: 852 } })), /refused/);
  await state.applying;
  const size = chrome.sent.filter((method) => /DeviceMetricsOverride/.test(method));
  assert.deepEqual(size, ['Emulation.setDeviceMetricsOverride', 'Emulation.clearDeviceMetricsOverride']);
});

interface RefusalCase { name: string; code: ErrorCode; message?: string; refused?: boolean; detached?: boolean }

test('an interception that a frame did not take is refused, unless the frame is gone', async () => {
  const cases: RefusalCase[] = [
    { name: 'Chrome refuses it for the frame', code: 'CDP_ERROR', refused: true },
    // The next command works again: the Person has already given back.
    { name: 'the Person took over for a moment', code: 'USER_IN_CONTROL', refused: true },
    { name: 'Chrome told that the frame is gone', code: 'CDP_ERROR', detached: true },
    { name: 'the extension knows no such frame', code: 'BAD_REQUEST', message: 'The CDP session is not attached to this tab.' },
    { name: 'Chrome knows no such session', code: 'DEBUGGER_DETACHED' },
  ];
  for (const { name, code, refused, detached, message = 'The frame did not take it.' } of cases) {
    const { chrome, engine, tell } = engineWithControl();
    const state = await engine.ensureTab(1);
    for (const id of ['first', 'second']) {
      tell('Target.attachedToTarget', { sessionId: id, targetInfo: { type: 'iframe', targetId: `frame ${id}` } });
    }
    const asked: string[] = [];
    chrome.before = (_method, sessionId) => {
      if (!sessionId) return;
      asked.push(sessionId);
      if (sessionId !== 'first') return;
      if (detached) tell('Target.detachedFromTarget', { sessionId });
      throw new ProtocolFailure({ code, message });
    };
    const change = engine.changeSettings(state, () => ({ rules: [{ id: 'rule-1', urlPattern: '*' }] }));
    if (refused) await assert.rejects(change, { code }, name);
    else await change;
    assert.equal(state.rules.length, refused ? 0 : 1, name);
    if (refused) continue;
    assert.deepEqual(asked, ['first', 'second'], `${name}: the other frame should get the rule`);
    await engine.changeSettings(state, () => ({ rules: [] }));
    assert.deepEqual(asked, ['first', 'second', 'second'], `${name}: nobody should ask it again`);
  }
});

test('a refused change is taken back before the next change begins', async () => {
  const { chrome, engine } = engineWithControl();
  const state = await engine.ensureTab(1);
  chrome.before = (method) => {
    if (method !== 'Emulation.setTouchEmulationEnabled') return;
    chrome.before = () => undefined;
    throw new Error('Chrome refused it.');
  };
  const refused = engine.changeSettings(state, () => ({ emulation: { width: 393, height: 852 } }));
  const next = engine.changeSettings(state, () => ({ emulation: { userAgent: 'Next' } }));
  await assert.rejects(refused, /refused/);
  await next;
  const cleared = chrome.sent.indexOf('Emulation.clearDeviceMetricsOverride');
  assert.ok(cleared >= 0 && cleared < chrome.sent.indexOf('agent Next'), chrome.sent.join());
});

test('a request during the removal of its rule still gets the answer of the rule', async () => {
  const { chrome, engine, tell } = engineWithControl();
  const state = await engine.ensureTab(1);
  await engine.changeSettings(state, () => ({ rules: [{ id: 'rule-1', urlPattern: '*', status: 202 }, { id: 'rule-2', urlPattern: '*', status: 203 }] }));
  chrome.sent.length = 0;
  const request = (requestId: string) => tell('Fetch.requestPaused', { requestId, request: { url: 'http://shop.example/order-api' } });
  chrome.before = (method) => {
    if (method !== 'Fetch.enable') return;
    chrome.before = () => undefined;
    request('during');
    throw new Error('Chrome refused it.');
  };
  await assert.rejects(engine.changeSettings(state, () => ({ rules: state.rules.slice(1) })), /refused/);
  assert.ok(chrome.sent.includes('answer 202'), chrome.sent.join());
  assert.ok(!chrome.sent.includes('Fetch.continueRequest'), chrome.sent.join());

  await engine.changeSettings(state, () => ({ rules: [] }));
  chrome.sent.length = 0;
  request('after');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(chrome.sent, ['Fetch.continueRequest']);
});
