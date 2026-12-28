import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { executeFirefoxStep } from '../../broker/firefox-commands.ts';
import { FirefoxNavigation } from '../../extension/src/background/firefox-navigation.ts';
import type { SendFirefoxStep } from '../../extension/src/background/firefox-navigation.ts';
import type { SpaceTab } from '../../extension/src/background/spaces.ts';
import type { BrokerClient } from '../../mcp/broker-client.ts';
import { FirefoxDriver } from '../../mcp/firefox/driver.ts';
import { PROTOCOL_VERSION } from '../../shared/protocol.ts';
import { connectPeer, jsonLines, listen, nativePeer, temporaryHome } from './broker-wire.ts';
import { brokerControl, launch, linux, nativeEntry } from './firefox-fixture.ts';

test('a page is read only after the extension approves, and reaches the Agent only if it accepts the request', linux, async (t) => {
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
    t: 'hello', protocol: PROTOCOL_VERSION, agentKey: 'firefox-read',
    token: (await readFile(join(state.home, 'token'), 'utf8')).trim(),
  });
  await agent.receive('welcome');

  const step = { kind: 'snapshot', context: 'approved-tab' };
  const document = { token: 'document', url: 'https://page.test/', title: 'Private page', nodes: [], owners: [] };
  async function answerRead(id: number) {
    const tree = await peer.receive('command');
    assert.partialDeepStrictEqual(tree, { method: 'browsingContext.getTree', params: { root: 'approved-tab' } });
    peer.send({ t: 'result', id: tree.id as number, ok: true, result: { contexts: [{ context: 'approved-tab', url: document.url, children: [] }] } });
    const walk = await peer.receive('command');
    assert.partialDeepStrictEqual(walk, {
      method: 'script.callFunction', params: { target: { context: 'approved-tab', sandbox: 'browser-pact' } },
    });
    peer.send({ t: 'result', id: walk.id as number, ok: true, result: { type: 'success', result: { type: 'array', value: [
      { type: 'number', value: 1 }, { type: 'string', value: JSON.stringify(document) },
    ] } } });
    assert.deepEqual(await extension.receive('firefox.done'), { t: 'firefox.done', requestId: id, id: 1, ok: true, result: null });
  }

  // A navigation approves no reading, so the first command the holder gets is the snapshot's.
  agent.send({ t: 'req', id: 1, op: 'tabs.navigate', args: { tabId: 6, reload: true } });
  const navigation = await extension.receive('req');
  extension.send({ t: 'firefox.step', requestId: navigation.id, id: 1, step });

  agent.send({ t: 'req', id: 2, op: 'tabs.snapshot', args: { tabId: 6 } });
  const read = await extension.receive('req');
  extension.send({ t: 'firefox.step', requestId: read.id, id: 1, step });
  await answerRead(read.id as number);
  extension.send({ t: 'res', id: read.id, ok: true, result: { blank: false } });
  const reply = await agent.receive('res');
  const frames = JSON.parse(gunzipSync(Buffer.from((reply.result as { packed: string }).packed, 'base64')).toString());
  assert.equal(frames[0].document.title, 'Private page');

  agent.send({ t: 'req', id: 3, op: 'tabs.snapshot', args: { tabId: 6 } });
  const refused = await extension.receive('req');
  extension.send({ t: 'firefox.step', requestId: refused.id, id: 1, step });
  await answerRead(refused.id as number);
  extension.send({ t: 'res', id: refused.id, ok: false, error: { code: 'STOPPED', message: 'Stopped.' } });
  assert.deepEqual(await agent.receive('res'), { t: 'res', id: 3, ok: false, error: { code: 'STOPPED', message: 'Stopped.' } });
  broker.child.stdin.end();
});

test('local files and protected pages are not read, and no step is approved for them', async (t) => {
  Object.defineProperty(globalThis, 'chrome', { configurable: true, value: {
    runtime: { getURL: () => 'moz-extension://id/firefox-tab.html' },
  } });
  t.after(() => Reflect.deleteProperty(globalThis, 'chrome'));
  const approve = (async () => assert.fail('A step was approved.')) as SendFirefoxStep;
  const read = (url: string) => new FirefoxNavigation().read(
    { tabId: 3 } as SpaceTab, 'tabs.snapshot', { tabId: 3 }, { url } as chrome.tabs.Tab, approve,
    async () => ({ url }) as chrome.tabs.Tab, async (run) => run(), () => 0, new AbortController().signal);
  await assert.rejects(read('file:///etc/passwd'), { code: 'LOCAL_FILE' });
  await assert.rejects(read('about:config'), { code: 'PROTECTED_PAGE' });
  assert.deepEqual(await read('about:blank'), { blank: true });
});

test('what was read while the Agent was paused is read again after Resume', async (t) => {
  Object.defineProperty(globalThis, 'chrome', { configurable: true, value: {
    runtime: { getURL: () => 'moz-extension://id/firefox-tab.html' },
    webNavigation: { getAllFrames: async () => [{ frameId: 7 }] },
  } });
  t.after(() => Reflect.deleteProperty(globalThis, 'chrome'));
  const url = 'https://page.test/';
  let pauses = 0;
  let resumed: Promise<void> = Promise.resolve();
  const resume = Promise.withResolvers<void>();
  let reads = 0;
  const approve = (async (step: { kind: string }) => {
    if (step.kind === 'context') return 'context';
    if (++reads === 1) { pauses += 1; resumed = resume.promise; }
    return null;
  }) as SendFirefoxStep;
  let done = false;
  const read = new FirefoxNavigation().read(
    { tabId: 3 } as SpaceTab, 'tabs.snapshot', { tabId: 3 }, { url } as chrome.tabs.Tab, approve,
    async () => ({ url }) as chrome.tabs.Tab, async (run) => { await resumed; return run(); }, () => pauses,
    new AbortController().signal).then(() => { done = true; });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(done, false, 'A paused Agent got the page.');
  resume.resolve();
  await read;
  assert.equal(reads, 2);
});

/** A top document with one iframe, as a holder would answer. `child` is what reading the iframe's document gives. */
function framedPage(topName: string, child: () => object) {
  const top = {
    token: 'top', url: 'https://page.test/', title: 'Framed', owners: [{ id: 3, name: '', elementId: '' }],
    nodes: [[1, 'RootWebArea', topName, null, [], null, true, [3]], [3, 'Iframe', '', null, [], null, true, []]],
  };
  return (async (method: string, params: { target?: { context: string } }) => {
    if (method === 'browsingContext.getTree') {
      return { contexts: [{ context: 'top', url: top.url, children: [{ context: 'inner', url: top.url, children: [] }] }] };
    }
    if (params.target!.context === 'inner') return child();
    return { type: 'success', result: { type: 'array', value: [
      { type: 'number', value: 1 }, { type: 'string', value: JSON.stringify(top) }, { type: 'window', value: { context: 'inner' } },
    ] } };
  }) as Parameters<typeof executeFirefoxStep>[0];
}

test('a frame that could not be read is named in the Snapshot', async () => {
  const command = framedPage('Framed', () => ({ type: 'exception' }));
  const broker = { on() {}, request: () => executeFirefoxStep(command, { kind: 'snapshot', context: 'top' }) };
  const { text } = await new FirefoxDriver(broker as unknown as BrokerClient).snapshot(1, { scope: 'full_page' });
  assert.match(text, /\n\(the content of 1 frame could not be read; take a new browser_snapshot\)$/);
});

test('a page too large to pass on fails with what to do', async () => {
  const command = framedPage(randomBytes(4_000_000).toString('base64'), () => ({ type: 'exception' }));
  await assert.rejects(executeFirefoxStep(command, { kind: 'snapshot', context: 'top' }), {
    code: 'UNSUPPORTED', message: /too large.*root, scope and maxLines do not reduce.*narrower/s,
  });
});

test('shared code imports nothing from the Broker or the MCP server', () => {
  const root = new URL('../../shared/', import.meta.url);
  const found = readdirSync(root).filter((file) =>
    /(?:from\s*|import\(\s*)['"]\.\.\/(?:broker|mcp)\//.test(readFileSync(new URL(file, root), 'utf8')));
  assert.deepEqual(found, []);
});
