import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { CONSOLE_LIMIT, NETWORK_LIMIT } from '../../mcp/chrome/driver.ts';
import type { BrokerClient } from '../../mcp/broker-client.ts';
import { catchChooser, FirefoxDriver } from '../../mcp/firefox/driver.ts';
import { HOLDER_SOCKET } from '../../firefox/holder-wire.ts';
import { ProtocolFailure } from '../../shared/protocol-error.ts';
import { listen, temporaryHome } from './broker-wire.ts';

function fixture() {
  const events = new EventEmitter();
  const broker = {
    refuse: false,
    on: events.on.bind(events),
    off: events.off.bind(events),
    async request(op: string) {
      if (op === 'page.settings' && broker.refuse) throw new ProtocolFailure({ code: 'INTERNAL', message: 'Firefox said no.' });
      return {};
    },
    inCall: <T>(_: unknown, run: () => T) => run(),
  };
  const driver = new FirefoxDriver(broker as unknown as BrokerClient);
  const control = (value: string) => events.emit('event', { type: 'control', space: { control: value, tabs: [{ tabId: 1 }] } });
  const page = (method: string, params: object) => events.emit('event', { type: 'firefox-page', tabId: 1, method, params });
  return { broker, driver, control, page };
}

test('as many requests and console messages are kept for a tab as in Chrome', () => {
  const { driver, page } = fixture();
  for (let id = 0; id <= Math.max(NETWORK_LIMIT, CONSOLE_LIMIT); id += 1) {
    page('request', { id: String(id), method: 'GET', url: 'https://page.test/', type: 'Fetch', headers: {} });
    page('console', { kind: 'console', level: 'log', text: 'x' });
  }
  assert.equal(driver.tab(1).net.size, NETWORK_LIMIT);
  assert.equal(driver.tab(1).console.length, CONSOLE_LIMIT);
});

test('rules that could not be put back are said not to be in force, and nothing acts on the page until they are', async () => {
  const { broker, driver, control } = fixture();
  const state = driver.tab(1);
  await driver.changeSettings(state, () => ({ rules: [{ id: 'rule-1', urlPattern: '*', block: true }] }));
  control('AGENT_CONTROL');
  control('USER_CONTROL');
  broker.refuse = true;
  control('AGENT_CONTROL');
  await delay(10);
  assert.match(state.notInForce ?? '', /Firefox said no/);
  let ran = 0;
  for (const name of ['browser_click', 'browser_navigate']) {
    await assert.rejects(driver.onPage(name, 1, async () => { ran += 1; }), /not in force.*Firefox said no/);
  }
  assert.equal(ran, 0);
  broker.refuse = false;
  await driver.onPage('browser_click', 1, async () => { ran += 1; });
  assert.equal(ran, 1);
  assert.equal(state.notInForce, undefined);
});

/** An upload through a chooser, where the page's trap has the input once `found` says so. */
function chooser() {
  const given: string[] = [];
  const scripts: string[] = [];
  const state = { found: false, frozen: false };
  const events = new EventEmitter();
  const broker = {
    on: events.on.bind(events),
    off: events.off.bind(events),
    async request(op: string, args: { script?: { function: string; byHandle?: boolean } }) {
      if (op === 'page.upload') given.push(op);
      if (op !== 'page.script') return {};
      const code = args.script!.function;
      scripts.push(code);
      if (state.frozen) return new Promise(() => {});
      if (code.includes('this.found')) return state.found ? { handle: 'input' } : {};
      return { handle: 'trap' };
    },
    inCall: <T>(_: unknown, run: () => T) => run(),
    outsideRun: <T>(run: () => T) => run(),
  };
  const driver = new FirefoxDriver(broker as unknown as BrokerClient);
  driver.listFrames = async () => ({ frames: [{ frameId: 'tab', url: 'https://page.test/' }] }) as never;
  const control = (value: string) => events.emit('event', { type: 'control', space: { control: value, tabs: [{ tabId: 1 }] } });
  const page = (method: string, params: object) => events.emit('event', { type: 'firefox-page', tabId: 1, method, params });
  return { driver, control, page, given, scripts, state };
}

test('a Pause does not use up the time that an upload has to get its chooser', { timeout: 30_000 }, async () => {
  const { driver, control, given, state } = chooser();
  driver.tab(1);
  control('AGENT_CONTROL');
  const upload = driver.uploadThroughChooser(1, ['/file'], async () => { control('AGENT_PAUSED'); });
  await delay(8_500);
  control('AGENT_CONTROL');
  await delay(200);
  state.found = true;
  await upload;
  assert.deepEqual(given, ['page.upload']);
});

test('a dialog that the click of an upload opens is reported at once, and the trap stays', { timeout: 6_000 }, async () => {
  const { driver, page, scripts, state } = chooser();
  driver.tab(1);
  await assert.rejects(driver.uploadThroughChooser(1, ['/file'], async () => {
    page('dialog', { type: 'confirm', message: 'Attach?' });
    state.frozen = true;
  }), /ELEMENT_NOT_ACTIONABLE|JavaScript dialog \(confirm\).*Attach\?/);
  // Answering it can still lead to the chooser, which must not open then.
  assert.ok(!scripts.some((code) => code.includes('this.stop')));
});

test('the chooser trap holds however long the click takes, and leaves the inputs as they were', () => {
  class Element { click() {} }
  class Input extends Element {
    type = 'file';
    disabled = false;
    isConnected = false;
    showPicker() {}
  }
  const listeners = new Set<unknown>();
  Object.assign(globalThis, {
    HTMLInputElement: Input, addEventListener: (_: string, listener: unknown) => listeners.add(listener),
    removeEventListener: (_: string, listener: unknown) => listeners.delete(listener),
  });
  const now = Date.now;
  try {
    const trap = catchChooser();
    // A Pause can hold the click back for minutes.
    Date.now = () => now() + 120_000;
    const input = new Input();
    input.click();
    assert.equal(trap.found, input);
    trap.stop();
    assert.equal(Object.hasOwn(Input.prototype, 'click'), false);
    assert.equal(listeners.size, 0);
  } finally {
    Date.now = now;
  }
});

test('a tool call waits out an extension that is slow to answer', { skip: process.platform !== 'linux' }, async (t) => {
  const state = temporaryHome(t);
  await mkdir(join(state.home, 'run'));
  // A holder whose Firefox is already up.
  const holder = createServer((socket) => socket.on('data', () => socket.write('{"t":"status","ready":true}\n')));
  await listen(holder, join(state.home, 'run', HOLDER_SOCKET));
  state.defer(() => { holder.close(); });
  /** What a busy extension takes: more than a second has been seen. */
  const slow = 1_500;
  const broker = Object.assign(new EventEmitter(), {
    home: state.home,
    async request(op: string, _: object, timeoutMs = 60_000) {
      assert.equal(op, 'hello');
      if (timeoutMs < slow) throw new ProtocolFailure({ code: 'TIMEOUT', message: 'The Broker did not reply before the deadline.' });
    },
  });
  await new FirefoxDriver(broker as unknown as BrokerClient).prepare('browser_click', {});
});
