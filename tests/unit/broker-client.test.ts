import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import type { Socket } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { jsonLines, listen, temporaryHome, within } from './broker-wire.ts';
import type { Message, Peer } from './broker-wire.ts';

interface BrokerClient {
  request(op: string, args: Message): Promise<unknown>;
  on(event: 'event', listener: (event: Message) => void): void;
  close(): void | Promise<void>;
}

const clientModule = new URL('../../mcp/broker-client.ts', import.meta.url);
const token = 'ab'.repeat(32);
const runClient = promisify(execFile);

async function fakeBroker(t: TestContext) {
  const state = temporaryHome(t);
  const run = join(state.home, 'run');
  await mkdir(run, { mode: 0o700 });
  await writeFile(join(state.home, 'token'), token + '\n', { mode: 0o600 });
  let accepted = 0;
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    accepted++;
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  await listen(server, join(run, 'broker.sock'));
  state.defer(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve, reject) => server.close((error) => {
      if (error) reject(error);
      else resolve();
    }));
  });

  const nextConnection = () => within(once(server, 'connection'), 'client connecting to fake broker')
    .then(([socket]) => jsonLines(socket as Socket));
  return { state, nextConnection, connections: () => accepted };
}

async function fixture(t: TestContext, agentName?: string) {
  const { state, nextConnection, connections } = await fakeBroker(t);
  const previousHome = process.env.BROWSER_PACT_HOME;
  const previousAgentName = process.env.BROWSER_PACT_AGENT_NAME;
  process.env.BROWSER_PACT_HOME = state.home;
  if (agentName === undefined) delete process.env.BROWSER_PACT_AGENT_NAME;
  else process.env.BROWSER_PACT_AGENT_NAME = agentName;
  state.defer(() => {
    if (previousHome === undefined) delete process.env.BROWSER_PACT_HOME;
    else process.env.BROWSER_PACT_HOME = previousHome;
    if (previousAgentName === undefined) delete process.env.BROWSER_PACT_AGENT_NAME;
    else process.env.BROWSER_PACT_AGENT_NAME = previousAgentName;
  });

  // Each test sets its agent environment before a fresh client import.
  const { BrokerClient } = await import(`${clientModule.href}?${encodeURIComponent(t.name)}`) as {
    BrokerClient: new () => BrokerClient;
  };
  const firstConnection = nextConnection();
  void firstConnection.catch(() => {});
  const client = new BrokerClient();
  state.defer(() => client.close());

  // A request may fail while the fake broker is still waiting for a wire message.
  function request(op = 'spaces.list', args: Message = {}) {
    const pending = client.request(op, args);
    void pending.catch(() => {});
    return pending;
  }

  return { client, firstConnection, nextConnection, request, connections };
}

function welcome(peer: Peer, greeting: Message) {
  peer.send({
    t: 'welcome', agentKey: greeting.agentKey, extensionReady: true,
    browser: { key: 'unknown' }, version: '0.0.0',
  });
}

function reply(peer: Peer, request: Message, result: unknown) {
  peer.send({ t: 'res', id: request.id, ok: true, result });
}

function assertBase64Url(value: unknown, bytes: number, pattern: RegExp) {
  assert.equal(typeof value, 'string');
  const encoded = String(value);
  assert.match(encoded, pattern);
  const decoded = Buffer.from(encoded, 'base64url');
  assert.equal(decoded.length, bytes);
  assert.equal(decoded.toString('base64url'), encoded);
}

for (const agentName of [undefined, 'Checkout agent']) {
  test(`connects lazily and sends hello with the ${agentName ? 'configured' : 'default'} agent name`, async (t) => {
    const { firstConnection, connections, request } = await fixture(t, agentName);
    await delay(100);
    assert.equal(connections(), 0);

    const pending = request();
    const socket = await firstConnection;
    const greeting = await socket.receive();
    assert.partialDeepStrictEqual(greeting, {
      t: 'hello', protocol: 2, token, agentName: agentName ?? `claude-code-${process.pid}`,
    });
    assertBase64Url(greeting.agentKey, 12, /^[A-Za-z0-9_-]{16}$/);
    assertBase64Url(greeting.reconnectSecret, 32, /^[A-Za-z0-9_-]{43}$/);
    welcome(socket, greeting);

    const wireRequest = await socket.receive();
    assert.partialDeepStrictEqual(wireRequest, { t: 'req', op: 'spaces.list', args: {} });
    reply(socket, wireRequest, { spaces: [] });
    assert.deepEqual(await within(pending, 'first request resolving'), { spaces: [] });
  });
}

test('separate client processes generate distinct agent keys and reconnect secrets', async (t) => {
  const { state, nextConnection } = await fakeBroker(t);
  createRequire(import.meta.url).resolve(fileURLToPath(clientModule));

  const identities: Message[] = [];
  for (let i = 0; i < 2; i++) {
    const accepted = nextConnection();
    const child = runClient(process.execPath, ['--input-type=module', '--eval', `
      import { BrokerClient } from ${JSON.stringify(clientModule.href)};
      const client = new BrokerClient();
      try {
        await client.request('spaces.list', {});
      } finally {
        await client.close();
      }
    `], {
      env: { ...process.env, BROWSER_PACT_HOME: state.home },
      signal: t.signal,
      timeout: 4000,
    });
    const socket = await Promise.race([
      accepted,
      child.then(() => assert.fail('the client exited before connecting')),
    ]);
    const greeting = await socket.receive();
    assertBase64Url(greeting.agentKey, 12, /^[A-Za-z0-9_-]{16}$/);
    assertBase64Url(greeting.reconnectSecret, 32, /^[A-Za-z0-9_-]{43}$/);
    identities.push(greeting);
    welcome(socket, greeting);
    reply(socket, await socket.receive('req'), { spaces: [] });
    await child;
  }

  assert.notEqual(identities[0].agentKey, identities[1].agentKey);
  assert.notEqual(identities[0].reconnectSecret, identities[1].reconnectSecret);
});

test('matches out-of-order replies by request id and delivers broker events', async (t) => {
  const { client, firstConnection, request } = await fixture(t);
  const spaces = request();
  const socket = await firstConnection;
  welcome(socket, await socket.receive());
  const first = await socket.receive();
  const tabs = request('tabs.list', { spaceId: 17 });
  const second = await socket.receive();
  assert.partialDeepStrictEqual(first, { t: 'req', op: 'spaces.list', args: {} });
  assert.partialDeepStrictEqual(second, { t: 'req', op: 'tabs.list', args: { spaceId: 17 } });
  assert.ok(Number.isInteger(first.id));
  assert.ok(Number.isInteger(second.id));
  assert.notEqual(first.id, second.id);

  const event = { type: 'debugger-detached', tabId: 41, reason: 'target_closed' };
  const delivered = new Promise<Message>((resolve) => {
    client.on('event', (message) => {
      if (message.type === event.type) resolve(message);
    });
  });
  socket.send({ t: 'evt', event });
  reply(socket, second, { tabs: [41] });
  reply(socket, first, { spaces: [17] });

  assert.deepEqual(await within(delivered, 'client delivering an event'), event);
  assert.deepEqual(await within(Promise.all([spaces, tabs]), 'replies resolving'), [
    { spaces: [17] }, { tabs: [41] },
  ]);
});

for (const op of ['tabs.list', 'input.batch'] as const) test(`allows the pause timeout reply to ${op} to arrive after the ordinary Broker deadline`, async (t) => {
  const { firstConnection, request } = await fixture(t);
  const initial = request();
  const socket = await firstConnection;
  welcome(socket, await socket.receive());
  reply(socket, await socket.receive('req'), { spaces: [] });
  await initial;

  t.mock.timers.enable({ apis: ['setTimeout'] });
  const queued = op === 'tabs.list' ? request(op, { spaceId: 17 }) : request(op, { tabId: 41, steps: [] });
  const wire = await socket.receive('req');
  t.mock.timers.tick(120_001);
  socket.send({
    t: 'res', id: wire.id, ok: false,
    error: { code: 'AGENT_PAUSED_TIMEOUT', message: 'The human paused the agent.' },
  });
  await assert.rejects(queued, { code: 'AGENT_PAUSED_TIMEOUT' });
});

test('each pause gives a request its whole time again, and one that is given up is cancelled', async (t) => {
  const { firstConnection, request } = await fixture(t);
  const initial = request();
  const socket = await firstConnection;
  welcome(socket, await socket.receive());
  reply(socket, await socket.receive('req'), { spaces: [] });
  await initial;

  t.mock.timers.enable({ apis: ['setTimeout'] });
  const queued = request('input.batch', { tabId: 41, steps: [] });
  let settled = false;
  void queued.catch(() => { settled = true; });
  const wire = await socket.receive('req');
  for (let pause = 0; pause < 3; pause += 1) {
    socket.send({ t: 'evt', event: { type: 'control', space: { spaceId: 17, control: 'AGENT_PAUSED' } } });
    t.mock.timers.tick(100_000);
    socket.send({ t: 'evt', event: { type: 'control', space: { spaceId: 17, control: 'AGENT_CONTROL' } } });
    const asked = request();
    reply(socket, await socket.receive('req'), {});
    await asked;
  }
  assert.equal(settled, false);
  t.mock.timers.tick(180_001);
  await assert.rejects(queued, { code: 'TIMEOUT' });
  const cancel = await socket.receive('req');
  const { cancelId } = wire.args as { cancelId: string };
  assert.equal(typeof cancelId, 'string');
  assert.partialDeepStrictEqual(cancel, { op: 'run.cancel', args: { runId: cancelId } });
});

test('the arguments of a request reach the wire unchanged, with the id that cancels it beside them', async (t) => {
  const { firstConnection, request } = await fixture(t);
  const report = { requestId: 'from the panel', id: 3, op: 'x', runs: [{ runId: 'inner', cancelId: 'inner' }], text: 'a\u2028b' };
  const sent = [['panel.report', { tabId: 41, report }], ['input.batch', { tabId: 41, steps: [], label: 'Typing' }], ['run.cancel', { runId: 'one' }]] as const;
  const asked = request(...sent[0]);
  const socket = await firstConnection;
  welcome(socket, await socket.receive());
  for (const [index, [op, args]] of sent.entries()) {
    const answer = index ? request(op, args) : asked;
    const wire = await socket.receive('req');
    const { cancelId, ...rest } = wire.args as Message;
    assert.equal(wire.op, op);
    assert.deepEqual(rest, args);
    assert.equal(typeof cancelId, 'string');
    reply(socket, wire, {});
    await answer;
  }
});

test('fails in-flight calls on a drop and reconnects on the next request with the same identity', async (t) => {
  const { client, firstConnection, nextConnection, request, connections } = await fixture(t);
  const firstCall = request();
  const socket = await firstConnection;
  const firstHello = await socket.receive();
  welcome(socket, firstHello);
  await socket.receive('req');
  const secondCall = request('tabs.list', { spaceId: 17 });
  await socket.receive('req');
  const failed = Promise.all([firstCall, secondCall].map((call) =>
    assert.rejects(call, { code: 'EXTENSION_NOT_CONNECTED' })));
  void failed.catch(() => {});
  const disconnected = new Promise<Message>((resolve) => {
    client.on('event', (event) => {
      if (event.type === 'extension' && event.connected === false) resolve(event);
    });
  });
  socket.destroy();
  await within(failed, 'pending calls failing on disconnect');
  assert.deepEqual(await within(disconnected, 'client announcing disconnect'), {
    type: 'extension', connected: false,
  });
  await delay(100);
  assert.equal(connections(), 1);

  const accepted = nextConnection();
  const resumed = request();
  const replacement = await accepted;
  const nextHello = await replacement.receive();
  assert.deepEqual(nextHello, firstHello);
  welcome(replacement, nextHello);
  const wireRequest = await replacement.receive('req');
  reply(replacement, wireRequest, { spaces: [17] });
  assert.deepEqual(await within(resumed, 'request resolving after reconnect'), { spaces: [17] });
});
