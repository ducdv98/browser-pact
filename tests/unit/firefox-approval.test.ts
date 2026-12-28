import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { startBroker } from '../../broker/broker.ts';
import { BrokerClient } from '../../mcp/broker-client.ts';
import type { BrokerToExtension } from '../../shared/protocol.ts';
import { PROTOCOL_VERSION } from '../../shared/protocol.ts';
import { connectPeer, jsonLines, listen, nativePeer, temporaryHome } from './broker-wire.ts';
import { brokerControl, launch, linux, nativeEntry } from './firefox-fixture.ts';

test('an Agent requiring Firefox cannot dispatch through a Broker without the authenticated holder', async (t) => {
  const state = temporaryHome(t);
  const messages: BrokerToExtension[] = [];
  let nativeMessage!: (message: Record<string, unknown>) => void;
  const broker = await startBroker({
    home: state.home,
    native: {
      subscribe(handler) {
        nativeMessage = handler;
        return () => {};
      },
      send(message) {
        messages.push(message);
        if (message.t === 'req') queueMicrotask(() => nativeMessage({ t: 'res', id: message.id, ok: true, result: null }));
        return true;
      },
    },
  });
  state.defer(broker.close);
  nativeMessage({ t: 'ready', extensionVersion: '0.0.0', protocol: PROTOCOL_VERSION, layout: 'dev' });
  const agent = await connectPeer(state, join(state.home, 'run', 'broker.sock'));
  agent.send({
    t: 'hello', protocol: PROTOCOL_VERSION, agentKey: 'require-firefox', browser: 'firefox',
    token: (await readFile(join(state.home, 'token'), 'utf8')).trim(),
  });
  await agent.receive('welcome');
  agent.send({ t: 'req', id: 1, op: 'spaces.create', args: { name: 'Refused' } });
  assert.partialDeepStrictEqual(await agent.receive('res'), { id: 1, ok: false, error: { code: 'EXTENSION_NOT_CONNECTED' } });
  assert.ok(!messages.some(({ t }) => t === 'req'));
});

test('the Firefox Broker client sends no operation to a Broker that did not negotiate Firefox', async (t) => {
  const state = temporaryHome(t);
  const messages: BrokerToExtension[] = [];
  let nativeMessage!: (message: Record<string, unknown>) => void;
  const broker = await startBroker({
    home: state.home,
    native: {
      subscribe(handler) {
        nativeMessage = handler;
        return () => {};
      },
      send(message) {
        messages.push(message);
        return true;
      },
    },
  });
  state.defer(broker.close);
  nativeMessage({ t: 'ready', extensionVersion: '0.0.0', protocol: PROTOCOL_VERSION, layout: 'dev' });
  const client = new BrokerClient({ home: state.home, browser: 'firefox' });
  state.defer(() => client.close());
  await assert.rejects(client.request('spaces.create', { name: 'Refused' }), {
    code: 'EXTENSION_NOT_CONNECTED', message: /does not support Firefox Agent commands/,
  });
  assert.ok(!messages.some(({ t }) => t === 'req'));
});

test('only an extension step for a live tab request is forwarded once to the Firefox holder', linux, async (t) => {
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
  assert.deepEqual(await peer.receive(), { t: 'hello', secret: 'test-secret' });
  peer.send({ t: 'welcome' });
  extension.send({ t: 'ready', extensionVersion: '0.0.0', protocol: PROTOCOL_VERSION, layout: 'dev' });
  await extension.receive('features');

  const agent = await connectPeer(state, join(state.home, 'run', 'broker.sock'));
  agent.send({
    t: 'hello', protocol: PROTOCOL_VERSION, agentKey: 'firefox-approval',
    token: (await readFile(join(state.home, 'token'), 'utf8')).trim(),
  });
  await agent.receive('welcome');
  const args = { tabId: 6, url: 'https://page.test/' };
  const step = { kind: 'navigate', context: 'approved-tab', url: args.url, wait: 'complete' };
  agent.send({ t: 'req', id: 1, op: 'firefox.step', args: step });
  assert.partialDeepStrictEqual(await agent.receive('res'), { id: 1, ok: false, error: { code: 'BAD_REQUEST' } });

  agent.send({ t: 'req', id: 2, op: 'spaces.list', args: {} });
  const list = await extension.receive('req');
  extension.send({ t: 'firefox.step', requestId: list.id, id: 1, step });
  extension.send({ t: 'res', id: list.id, ok: true, result: [] });
  assert.partialDeepStrictEqual(await agent.receive('res'), { id: 2, ok: true });

  agent.send({ t: 'req', id: 3, op: 'tabs.navigate', args });
  const rejected = await extension.receive('req');
  extension.send({ t: 'res', id: rejected.id, ok: false, error: { code: 'NOT_OWNER', message: 'This Agent does not own the Space.' } });
  assert.partialDeepStrictEqual(await agent.receive('res'), { id: 3, ok: false, error: { code: 'NOT_OWNER' } });
  extension.send({ t: 'firefox.step', requestId: rejected.id, id: 1, step });

  agent.send({ t: 'req', id: 4, op: 'tabs.navigate', args: { ...args, method: 'browser.close', context: 'unapproved-tab' } });
  const approved = await extension.receive('req');
  extension.send({ t: 'command', id: approved.id, method: 'browser.close', params: {} });
  extension.send({ t: 'firefox.step', requestId: approved.id, id: 1, step });
  extension.send({ t: 'firefox.step', requestId: approved.id, id: 1, step });
  assert.deepEqual(await peer.receive('command'), {
    t: 'command', id: 1, method: 'browsingContext.navigate',
    params: { context: 'approved-tab', url: args.url, wait: 'complete' },
  });
  peer.send({ t: 'result', id: 1, ok: true, result: { url: step.url } });
  const result = await extension.receive('firefox.done');
  assert.deepEqual(result, { t: 'firefox.done', requestId: approved.id, id: 1, ok: true, result: { url: step.url } });
  extension.send({ t: 'firefox.step', requestId: approved.id, id: 1, step });
  extension.send({ t: 'res', id: approved.id, ok: true, result: result.result });
  assert.partialDeepStrictEqual(await agent.receive('res'), { id: 4, ok: true });

  (await next).send({ id: 5, method: 'browsingContext.getTree', params: { maxDepth: 0 } });
  assert.deepEqual(await peer.receive('command'), {
    t: 'command', id: 2, method: 'browsingContext.getTree', params: { maxDepth: 0 },
  });
  peer.send({ t: 'result', id: 2, ok: true, result: { contexts: [] } });
  broker.child.stdin.end();
});
