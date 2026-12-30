import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';
import { holdScripts } from '../../broker/firefox-agent-script.ts';
import { createFirefoxObserver } from '../../broker/firefox-observe.ts';
import { createLeases } from '../../firefox/holder-leases.ts';
import { commandDeadlineMs } from '../../firefox/holder-wire.ts';
import { AGENT_SANDBOX } from '../../shared/firefox-commands.ts';
import { PROTOCOL_VERSION } from '../../shared/protocol.ts';
import { connectPeer, jsonLines, listen, nativePeer, temporaryHome } from './broker-wire.ts';
import { brokerControl, launch, linux, nativeEntry } from './firefox-fixture.ts';

const settled = () => new Promise((resolve) => setTimeout(resolve, 10));

function recorder() {
  const commands: { method: string; params: any }[] = [];
  const command = async <Result>(method: string, params: any) => {
    commands.push({ method, params });
    return (method === 'browsingContext.getTree' ? { contexts: [{ context: params.root, children: [] }] } : {}) as Result;
  };
  /** The contexts in whose script sandbox something was run. */
  const halted = () => commands.filter(({ params }) => params.target?.sandbox === AGENT_SANDBOX).map(({ params }) => params.target.context);
  return { commands, command, halted };
}

test('a lift stops the scripts of each frame in which the Agent ran one, and no script starts after it', async () => {
  const { command, halted } = recorder();
  const observer = createFirefoxObserver({ command, deliver: () => {} });
  observer.watch({ context: 'tab', tabId: 4, agentKey: 'agent' });
  observer.watch({ context: 'other', tabId: 5, agentKey: 'agent' });
  assert.equal(observer.scripted('tab'), true);
  assert.equal(observer.scripted('tab', 'frame'), true);
  observer.lift('tab');
  observer.lift('other');
  await settled();
  assert.deepEqual(halted(), ['tab', 'frame']);
  assert.equal(observer.scripted('tab'), false);
});

test('the Session holder stops the Agent’s scripts when its Broker is gone', async () => {
  const { command, halted } = recorder();
  const leases = createLeases(command);
  leases.sent('script.callFunction', { target: { context: 'tab', sandbox: AGENT_SANDBOX } });
  leases.sent('script.callFunction', { target: { context: 'read', sandbox: 'browser-pact' } });
  leases.sent('script.callFunction', { target: { context: 'page' } });
  await leases.release();
  assert.deepEqual(halted(), ['tab']);
  await leases.release();
  assert.deepEqual(halted(), ['tab']);
});

test('a script of the Agent has the time that browser_evaluate allows', () => {
  assert.equal(commandDeadlineMs('script.callFunction', { target: { sandbox: AGENT_SANDBOX } }), 125_000);
  assert.equal(commandDeadlineMs('script.callFunction', { target: { sandbox: 'browser-pact' } }), 60_000);
});

/** A window with no more than what `holdScripts` replaces, in which reading a reply fails once its request ends. */
const WINDOW = `
  window = globalThis;
  window.EventTarget = class { addEventListener() {} removeEventListener() {} };
  for (const name of ['MutationObserver', 'IntersectionObserver', 'ResizeObserver', 'PerformanceObserver']) {
    window[name] = class { observe() {} disconnect() {} };
  }
  window.XMLHttpRequest = class { send() {} abort() {} };
  window.WebSocket = window.EventSource = class {};
  window.scheduler = {
    postTask: (callback) => new Promise((resolve) => setImmediate(() => resolve(callback()))),
    yield: () => new Promise((resolve) => setImmediate(resolve)),
  };
  const later = (signal) => new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
  window.ReadableStreamDefaultReader = class {
    constructor(signal) { this.signal = signal; }
    read() { return later(this.signal); }
    get closed() { return later(this.signal); }
  };
  window.ReadableStream = class {
    constructor(signal) { this.signal = signal; }
    getReader() { return new ReadableStreamDefaultReader(this.signal); }
    pipeTo() { return later(this.signal); }
    values() { const signal = this.signal; return { next: () => later(signal), return: async () => ({ done: true }) }; }
    [Symbol.asyncIterator]() { return this.values(); }
  };
  window.Response = class {
    constructor(signal) { this.signal = signal; this.body = new ReadableStream(signal); }
    text() { return later(this.signal); }
    json() { return later(this.signal); }
  };
  window.fetch = async (input, { signal }) => new Response(signal);
`;

function heldWindow() {
  const log: string[] = [];
  const realm = createContext({
    log, setTimeout, clearTimeout, setInterval, clearInterval, setImmediate, AbortController, AbortSignal,
    requestAnimationFrame: () => 0, cancelAnimationFrame: () => {}, requestIdleCallback: () => 0, cancelIdleCallback: () => {},
  });
  runInContext(`${WINDOW}; (${holdScripts})();`, realm);
  return {
    log,
    /** Waits in the script for `wait`, and notes whatever runs after it, however it ends. */
    start: (name: string, wait: string) => runInContext(
      `(async () => { try { ${wait}; log.push('${name}'); } catch { log.push('${name} caught'); } finally { log.push('${name} finally'); } })(); 0`,
      realm),
    halt: () => runInContext("globalThis[Symbol.for('browser-pact.script')].halt()", realm),
  };
}

for (const [name, wait] of [
  ['a posted task', 'await scheduler.postTask(() => {})'],
  ['a yield', 'await scheduler.yield()'],
  ['reading a reply as text', "await (await fetch('/')).text()"],
  ['reading a reply as JSON', "await (await fetch('/')).json()"],
  ['reading a reply’s body', "await (await fetch('/')).body.getReader().read()"],
  ['the end of a reply’s body', "await (await fetch('/')).body.getReader().closed"],
  ['piping a reply’s body', "await (await fetch('/')).body.pipeTo({})"],
  ['going through a reply’s body', "for await (const chunk of (await fetch('/')).body) log.push('chunk')"],
]) {
  test(`what waits for ${name} goes no further after a halt`, async () => {
    const window = heldWindow();
    window.start(name, wait);
    // Long enough for the reply of a request, and not for a task or a yield.
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    window.halt();
    await settled();
    assert.deepEqual(window.log, []);
  });
}

test('a script in a frame is not sent when the Agent loses the tab while the frame is looked up', linux, async (t) => {
  const state = temporaryHome(t);
  await mkdir(join(state.home, 'run'));
  const holder = createServer();
  await listen(holder, join(state.home, 'run', 'firefox-holder.sock'));
  state.defer(() => { holder.close(); });
  const connected = once(holder, 'connection');
  const control = await brokerControl(state);
  const next = control.next();
  const broker = launch(state, nativeEntry, {
    BROWSER_PACT_FIREFOX_HOLDER_SECRET: 'test-secret', TEST_FIREFOX_BROKER_SOCKET: control.path,
  }, true);
  const extension = nativePeer(broker.child.stdout, broker.child.stdin);
  state.defer(() => { broker.child.stdin.end(); });
  await (await next).receive('started');
  const [socket] = await connected;
  const peer = jsonLines(socket);
  state.defer(peer.destroy);
  await peer.receive();
  peer.send({ t: 'welcome' });
  extension.send({ t: 'ready', extensionVersion: '0.0.0', protocol: PROTOCOL_VERSION, layout: 'dev' });
  await extension.receive('features');
  const agent = await connectPeer(state, join(state.home, 'run', 'broker.sock'));
  agent.send({
    t: 'hello', protocol: PROTOCOL_VERSION, agentKey: 'firefox-script',
    token: (await readFile(join(state.home, 'token'), 'utf8')).trim(),
  });
  await agent.receive('welcome');

  /** Answers the holder's commands until one that looks up the frame. */
  async function command(wanted: (sent: { method?: unknown; params?: unknown }) => boolean) {
    for (;;) {
      const sent = await peer.receive('command');
      if (wanted(sent)) return sent;
      peer.send({ t: 'result', id: sent.id as number, ok: true, result: {} });
    }
  }
  const script = { function: 'async function() { return 1; }', realm: 'agent' };
  agent.send({ t: 'req', id: 1, op: 'page.script', args: { tabId: 6, frameId: 'frame', script } });
  const request = await extension.receive('req');
  extension.send({ t: 'firefox.watch', context: 'tab', tabId: 6, agentKey: 'firefox-script' });
  extension.send({ t: 'firefox.step', requestId: request.id, id: 1, step: { kind: 'script', context: 'tab', frame: 'frame', script } });
  // The first look at the tree is the watch's own, the second the one for the script's frame.
  const watched = await command((sent) => sent.method === 'browsingContext.getTree');
  peer.send({ t: 'result', id: watched.id as number, ok: true, result: { contexts: [{ context: 'tab', children: [] }] } });
  const tree = await command((sent) => sent.method === 'browsingContext.getTree');
  extension.send({ t: 'firefox.lift', context: 'tab' });
  // The halt shows that the Broker has heard of it.
  const halt = await command((sent) => JSON.stringify(sent.params).includes('halt()'));
  peer.send({ t: 'result', id: halt.id as number, ok: true, result: {} });
  peer.send({ t: 'result', id: tree.id as number, ok: true, result: { contexts: [
    { context: 'tab', children: [{ context: 'frame', children: [] }] },
  ] } });
  assert.partialDeepStrictEqual(await extension.receive('firefox.done'), { ok: false, error: { code: 'USER_IN_CONTROL' } });
  broker.child.stdin.end();
});
