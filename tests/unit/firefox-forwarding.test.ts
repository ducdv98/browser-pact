import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { PROTOCOL_VERSION } from '../../shared/protocol.ts';
import { connectPeer, jsonLines, listen, nativePeer, temporaryHome } from './broker-wire.ts';
import { brokerControl, launch, linux, nativeEntry } from './firefox-fixture.ts';

async function forwarding(t: TestContext) {
  const state = temporaryHome(t);
  await mkdir(join(state.home, 'run'));
  const server = createServer();
  await listen(server, join(state.home, 'run', 'firefox-holder.sock'));
  state.defer(() => { server.close(); });
  const connected = once(server, 'connection');
  const control = await brokerControl(state);
  const started = control.next();
  const broker = launch(state, nativeEntry, {
    BROWSER_PACT_FIREFOX_HOLDER_SECRET: 'test-secret', TEST_FIREFOX_BROKER_SOCKET: control.path,
  }, true);
  const extension = nativePeer(broker.child.stdout, broker.child.stdin);
  state.defer(() => { broker.child.stdin.end(); });
  const trusted = await started;
  await trusted.receive('started');
  const [socket] = await connected;
  const holder = jsonLines(socket);
  state.defer(holder.destroy);
  assert.deepEqual(await holder.receive(), { t: 'hello', secret: 'test-secret' });

  extension.send({ t: 'ready', extensionVersion: '0.0.0', protocol: PROTOCOL_VERSION, layout: 'dev' });
  await extension.receive('features');
  const agent = await connectPeer(state, join(state.home, 'run', 'broker.sock'));
  agent.send({
    t: 'hello', protocol: PROTOCOL_VERSION, agentKey: 'firefox-forwarding',
    token: (await readFile(join(state.home, 'token'), 'utf8')).trim(),
  });
  await agent.receive('welcome');
  await extension.receive('agent');
  return { agent, extension, holder, trusted };
}

test('the Broker returns a size error to the Agent when a Firefox step reply exceeds the native limit', linux, async (t) => {
  const { agent, extension, holder } = await forwarding(t);
  holder.send({ t: 'welcome' });
  agent.send({ t: 'req', id: 23, op: 'tabs.navigate', args: { tabId: 1, reload: true } });
  const request = await extension.receive('req');
  extension.send({ t: 'firefox.step', requestId: request.id, id: 1, step: { kind: 'page', context: 'tab' } });
  const command = await holder.receive('command');
  holder.send({
    t: 'result', id: command.id, ok: true,
    result: { type: 'success', result: { value: JSON.stringify({ title: '€'.repeat(400_000) }) } },
  });
  const reply = await extension.receive('firefox.done');
  assert.partialDeepStrictEqual(reply, {
    requestId: request.id, id: 1, ok: false, error: { code: 'INTERNAL', message: 'The Firefox reply exceeds the native messaging limit (1 MiB).' },
  });
  extension.send({ t: 'res', id: request.id, ok: false, error: reply.error });
  assert.deepEqual(await agent.receive('res'), { t: 'res', id: 23, ok: false, error: reply.error });

  agent.send({ t: 'req', id: 24, op: 'tabs.navigate', args: { tabId: 1, reload: true } });
  const next = await extension.receive('req');
  extension.send({ t: 'firefox.step', requestId: next.id, id: 1, step: { kind: 'page', context: 'tab' } });
  const followup = await holder.receive('command');
  holder.send({
    t: 'result', id: followup.id, ok: true, result: { type: 'success', result: { value: '{"title":"Ready"}' } },
  });
  assert.partialDeepStrictEqual(await extension.receive('firefox.done'), { requestId: next.id, ok: true, result: { title: 'Ready' } });
});

for (const reason of ['Agent disconnect', 'control revoked'] as const) {
  test(`a Firefox approval waiting for the holder is discarded after ${reason}`, linux, async (t) => {
    const { agent, extension, holder, trusted } = await forwarding(t);
    agent.send({ t: 'req', id: 23, op: 'tabs.navigate', args: { tabId: 1, reload: true } });
    const request = await extension.receive('req');
    extension.send({ t: 'firefox.step', requestId: request.id, id: 1, step: { kind: 'reload', context: 'tab', wait: 'complete' } });
    extension.send({ t: 'ping', n: 1 });
    await extension.receive('pong');
    if (reason === 'Agent disconnect') {
      agent.destroy();
      assert.partialDeepStrictEqual(await extension.receive('agent'), { connected: false });
    } else {
      extension.send({ t: 'res', id: request.id, ok: false, error: { code: 'USER_IN_CONTROL', message: 'Control was revoked.' } });
      assert.partialDeepStrictEqual(await agent.receive('res'), { id: 23, ok: false });
    }
    holder.send({ t: 'welcome' });
    trusted.send({ id: 24, method: 'browsingContext.getTree', params: {} });
    assert.partialDeepStrictEqual(await holder.receive('command'), { method: 'browsingContext.getTree' });
    holder.send({ t: 'result', id: 1, ok: true, result: { contexts: [] } });
    assert.partialDeepStrictEqual(await trusted.receive('result'), { id: 24, ok: true });
  });
}

test('keys and buttons are released after input that failed, also when control was taken away meanwhile', linux, async (t) => {
  const { agent, extension, holder } = await forwarding(t);
  holder.send({ t: 'welcome' });
  agent.send({ t: 'req', id: 23, op: 'input.batch', args: { tabId: 1, steps: [] } });
  const request = await extension.receive('req');
  const input = { type: 'key', events: [{ down: true, key: 'a' }, { down: false, key: 'a' }] };
  extension.send({ t: 'firefox.step', requestId: request.id, id: 1, step: { kind: 'input', context: 'tab', input } });
  const perform = await holder.receive('command');
  assert.equal(perform.method, 'input.performActions');
  extension.send({ t: 'res', id: request.id, ok: false, error: { code: 'USER_IN_CONTROL', message: 'Control was revoked.' } });
  assert.partialDeepStrictEqual(await agent.receive('res'), { id: 23, ok: false });
  holder.send({ t: 'result', id: perform.id, ok: false, error: 'The input failed.' });
  assert.partialDeepStrictEqual(await holder.receive('command'), { method: 'input.releaseActions', params: { context: 'tab' } });
});

test('a release is forwarded also while the step before it is still under way', linux, async (t) => {
  const { agent, extension, holder } = await forwarding(t);
  holder.send({ t: 'welcome' });
  agent.send({ t: 'req', id: 23, op: 'input.batch', args: { tabId: 1, steps: [] } });
  const request = await extension.receive('req');
  const step = (id: number, input: object) =>
    extension.send({ t: 'firefox.step', requestId: request.id, id, step: { kind: 'input', context: 'tab', input } });
  step(1, { type: 'press', x: 1, y: 1, button: 0 });
  const press = await holder.receive('command');
  assert.equal(press.method, 'input.performActions');
  step(2, { type: 'release-all' });
  // The extension gives up on the whole request, as after Take over.
  extension.send({ t: 'res', id: request.id, ok: false, error: { code: 'USER_IN_CONTROL', message: 'Taken over.' } });
  await agent.receive('res');
  holder.send({ t: 'result', id: press.id, ok: true, result: {} });
  assert.partialDeepStrictEqual(await holder.receive('command'), { method: 'input.releaseActions', params: { context: 'tab' } });
});

test('the Broker answers a Person step of another kind with an error, and runs nothing', linux, async (t) => {
  const { extension, holder } = await forwarding(t);
  holder.send({ t: 'welcome' });
  extension.send({ t: 'firefox.step', requestId: -1, id: 1, step: { kind: 'reload', context: 'tab', wait: 'complete' } });
  extension.send({ t: 'ping', n: 1 });
  const reply = await extension.receive('firefox.done');
  assert.partialDeepStrictEqual(reply, { requestId: -1, id: 1, ok: false, error: { code: 'BAD_REQUEST' } });
});
