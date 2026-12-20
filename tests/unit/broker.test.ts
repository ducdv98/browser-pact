import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
  connectPeer, listen, nativePeer, temporaryHome, within,
} from './broker-wire.ts';
import type { Message, Peer } from './broker-wire.ts';

const brokerEntry = createRequire(import.meta.url).resolve('../../broker/broker.ts');
const tokenObserver = fileURLToPath(new URL('./observe-token-comparison.ts', import.meta.url));
const mebibyte = 1024 * 1024;
const agentKey = 'Agent_A-01234567';
const otherKey = 'Agent_B-01234567';
const secret = Buffer.alloc(32, 7).toString('base64url');
const otherSecret = Buffer.alloc(32, 8).toString('base64url');

function hello(token: string, fields: Message = {}): Message {
  return { t: 'hello', protocol: 2, token, agentKey, agentName: 'Checkout agent',
    reconnectSecret: secret, ...fields };
}

function launchBroker(state: ReturnType<typeof temporaryHome>, observeComparison = false) {
  const { home } = state;
  const args = observeComparison ? ['--import', tokenObserver, brokerEntry] : [brokerEntry];
  const child = spawn(process.execPath, args, {
    env: { ...process.env, BROWSER_PACT_HOME: home },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
  const exited = new Promise<number | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  state.defer(async () => {
    child.stdin.end();
    try {
      await within(exited, 'broker shutdown', 2000);
    } catch (error) {
      child.kill('SIGKILL');
      await exited;
      throw error;
    }
  });
  const extension = nativePeer(child.stdout, child.stdin);
  extension.send({ t: 'ready', extensionVersion: '0.0.0', protocol: 2, layout: 'dev' });
  return { child, extension, exited, stderr: () => stderr };
}

async function startBroker(
  t: TestContext,
  prepare?: (home: string, socketPath: string) => Promise<void>,
  observeComparison = false,
) {
  const state = temporaryHome(t);
  const { home } = state;
  const socketPath = join(home, 'run', 'broker.sock');
  await prepare?.(home, socketPath);
  const broker = launchBroker(state, observeComparison);

  const client = await within((async () => {
    while (broker.child.exitCode === null && broker.child.signalCode === null) {
      try {
        return await connectPeer(state, socketPath);
      } catch (error) {
        if (!['ENOENT', 'ECONNREFUSED'].includes((error as NodeJS.ErrnoException).code ?? '')) {
          throw error;
        }
        if (broker.stderr().split('\n').includes('Not implemented in this build.')) {
          assert.fail('Not implemented in this build. The broker did not serve its socket.');
        }
        await delay(20, undefined, { signal: t.signal });
      }
    }
    const code = await broker.exited;
    assert.equal(code, 0, broker.stderr());
    assert.fail('The broker exited before serving its socket.');
  })(), 'broker listening', 2500, () => `The broker did not accept connections. ${broker.stderr()}`);

  await broker.extension.receive('features');
  const token = (await readFile(join(home, 'token'), 'utf8')).trim();
  return { ...broker, state, home, socketPath, token, client };
}

async function authenticate(client: Peer, token: string, fields: Message = {}) {
  const greeting = hello(token, fields);
  client.send(greeting);
  const reply = await client.receive();
  assert.partialDeepStrictEqual(reply, {
    t: 'welcome', agentKey: greeting.agentKey, extensionReady: true,
  });
  return reply;
}

async function rejectHello(client: Peer, greeting: Message, error: Message) {
  client.send(greeting);
  assert.partialDeepStrictEqual(await client.receive(), { t: 'bye', error });
  await within(client.closed, 'rejected connection closing');
}

test('uses a constant-time comparison for matching and mismatched tokens', async (t) => {
  const { client, token, state, home, socketPath } = await startBroker(t, undefined, true);
  const wrongToken = token === 'ab'.repeat(32) ? 'cd'.repeat(32) : 'ab'.repeat(32);
  await rejectHello(client, hello(wrongToken, { protocol: 99 }), {
    code: 'UNAUTHORIZED', message: 'Invalid or missing token.',
  });
  const authorized = await connectPeer(state, socketPath);
  await authenticate(authorized, token);
  const observations = join(home, 'token-compared');
  assert.ok(existsSync(observations), 'the broker did not use the constant-time token comparison');
  const outcomes = (await readFile(observations, 'utf8')).trim().split('\n');
  assert.ok(outcomes.includes('different'), 'the mismatched token was compared in constant time');
  assert.ok(outcomes.includes('equal'), 'the matching token was compared in constant time');
});

test('rejects a missing token or a first message other than hello', async (t) => {
  const { client, state, token, socketPath } = await startBroker(t);
  const unauthorized = { code: 'UNAUTHORIZED', message: 'Invalid or missing token.' };
  await rejectHello(client, hello(token, { token: undefined }), unauthorized);
  const shortToken = await connectPeer(state, socketPath);
  await rejectHello(shortToken, hello(token.slice(2)), unauthorized);
  const notHello = await connectPeer(state, socketPath);
  await rejectHello(notHello, { t: 'req', id: 1, op: 'spaces.list', args: {} }, unauthorized);
});

test('accepts protocols 2 and 1 and rejects an unsupported protocol', async (t) => {
  const { client, state, token, socketPath } = await startBroker(t);
  const { version } = await authenticate(client, token);
  assert.equal(typeof version, 'string');
  const previous = await connectPeer(state, socketPath);
  await authenticate(previous, token, { protocol: 1, agentKey: otherKey });
  const unsupported = await connectPeer(state, socketPath);
  await rejectHello(unsupported, hello(token, { protocol: 99 }), {
    code: 'BAD_REQUEST',
    message: `Protocol 99 unsupported; broker ${version} speaks 2. Restart the agent session.`,
  });
});

test('rejects malformed and duplicate agent keys', async (t) => {
  const { client, state, token, socketPath } = await startBroker(t);
  await authenticate(client, token, { agentKey: 'A_-b0123' });
  const longest = await connectPeer(state, socketPath);
  await authenticate(longest, token, { agentKey: 'K'.repeat(64) });
  for (const invalid of ['short77', 'K'.repeat(65), 'key.with.dot', 'validKey\n', undefined]) {
    const invalidClient = await connectPeer(state, socketPath);
    await rejectHello(invalidClient, hello(token, { agentKey: invalid }), { code: 'BAD_REQUEST' });
  }
  const duplicate = await connectPeer(state, socketPath);
  await rejectHello(duplicate, hello(token, { agentKey: 'A_-b0123' }), {
    code: 'UNAUTHORIZED', message: 'This agentKey is already connected.',
  });
});

test('drops a connection that stays unauthenticated for five seconds', async (t) => {
  const { client } = await startBroker(t);
  const startedAt = performance.now();
  await within(client.closed, 'unauthenticated connection closing', 6500);
  assert.ok(performance.now() - startedAt >= 4500, 'the broker closed before the hello deadline');
});

test('rejects a complete request line over 1 MiB, measured in bytes', async (t) => {
  const { client, token } = await startBroker(t);
  await authenticate(client, token);
  client.send({ t: 'req', id: 7, op: 'spaces.create', args: { name: 'é'.repeat(mebibyte / 2) } });
  assert.partialDeepStrictEqual(await client.receive('res'), {
    t: 'res', ok: false, error: { code: 'BAD_REQUEST', message: 'Request exceeds 1 MB.' },
  });
});

test('drops a socket when its unfinished line buffers over 4 MiB', async (t) => {
  const { client, token } = await startBroker(t);
  await authenticate(client, token);
  const prefix = '{"t":"req","id":7,"op":"spaces.create","args":{"name":"';
  await client.write(prefix + 'a'.repeat(4 * mebibyte - prefix.length));
  await delay(100);
  assert.equal(client.isClosed(), false);
  await client.write('a');
  await within(client.closed, 'over-buffered connection closing');
});

test('stamps the authenticated agentKey and maps extension responses back to the client', async (t) => {
  const { client, state, token, extension, socketPath } = await startBroker(t);
  await authenticate(client, token);
  const other = await connectPeer(state, socketPath);
  await authenticate(other, token, { agentKey: otherKey });

  client.send({ t: 'req', id: 700, agentKey: otherKey, op: 'tabs.list', args: { spaceId: 17 } });
  other.send({ t: 'req', id: 700, agentKey, op: 'spaces.list', args: {} });
  const requests = [await extension.receive('req'), await extension.receive('req')];
  const first = requests.find((request) => request.op === 'tabs.list');
  const second = requests.find((request) => request.op === 'spaces.list');
  assert.ok(first);
  assert.ok(second);
  assert.partialDeepStrictEqual(first, { agentKey, args: { spaceId: 17 } });
  assert.partialDeepStrictEqual(second, { agentKey: otherKey, args: {} });
  assert.ok(Number.isInteger(first.id));
  assert.ok(Number.isInteger(second.id));
  assert.notEqual(first.id, second.id);

  extension.send({ t: 'res', id: second.id, ok: true, result: { spaces: [2] } });
  extension.send({ t: 'res', id: first.id, ok: true, result: { tabs: [1] } });
  assert.deepEqual(await client.receive('res'), { t: 'res', id: 700, ok: true, result: { tabs: [1] } });
  assert.deepEqual(await other.receive('res'), { t: 'res', id: 700, ok: true, result: { spaces: [2] } });
});

test('returns a structured error for an oversized UTF-8 reply and keeps the connection', async (t) => {
  const { client, token, extension } = await startBroker(t);
  await authenticate(client, token);

  client.send({ t: 'req', id: 51, op: 'spaces.list', args: {} });
  const first = await extension.receive('req');
  extension.send({ t: 'res', id: first.id, ok: true, result: 'é'.repeat(2 * mebibyte) });
  assert.deepEqual(await client.receive('res'), {
    t: 'res', id: 51, ok: false, error: { code: 'INTERNAL', message: 'Response exceeds 4 MiB.' },
  });

  client.send({ t: 'req', id: 52, op: 'spaces.list', args: {} });
  const next = await extension.receive('req');
  extension.send({ t: 'res', id: next.id, ok: true, result: { spaces: [] } });
  assert.deepEqual(await client.receive('res'), { t: 'res', id: 52, ok: true, result: { spaces: [] } });
});

test('gives reconnects with the same secret the same proof and substitutes bad secrets', async (t) => {
  const { client, state, token, extension, socketPath } = await startBroker(t);
  const expectedProof = 'dc4bf80c77473d130fa0de86ba4018fe98bb214005e6a5891d12ba91446f9e81';
  await authenticate(client, token);
  const connected = { t: 'agent', agentKey, agentName: 'Checkout agent', connected: true };
  assert.deepEqual(await extension.receive('agent'), { ...connected, reconnectProof: expectedProof });

  client.destroy();
  assert.partialDeepStrictEqual(await extension.receive('agent'), { agentKey, connected: false });
  const reconnect = await connectPeer(state, socketPath);
  await authenticate(reconnect, token);
  assert.deepEqual(await extension.receive('agent'), { ...connected, reconnectProof: expectedProof });

  reconnect.destroy();
  await extension.receive('agent');
  const replacement = await connectPeer(state, socketPath);
  await authenticate(replacement, token, { reconnectSecret: otherSecret });
  const different = await extension.receive('agent');
  assert.match(String(different.reconnectProof), /^[0-9a-f]{64}$/);
  assert.notEqual(different.reconnectProof, expectedProof);

  replacement.destroy();
  await extension.receive('agent');
  const fallbackProofs = [];
  for (const reconnectSecret of [undefined, 'invalid']) {
    const fallback = await connectPeer(state, socketPath);
    await authenticate(fallback, token, { reconnectSecret });
    const { reconnectProof } = await extension.receive('agent');
    assert.match(String(reconnectProof), /^[0-9a-f]{64}$/);
    fallbackProofs.push(reconnectProof);
    fallback.destroy();
    await extension.receive('agent');
  }
  assert.notEqual(fallbackProofs[0], fallbackProofs[1]);
});

test('routes targeted events to one agent and broadcasts to both agents', async (t) => {
  const { client, state, token, extension, socketPath } = await startBroker(t);
  await authenticate(client, token);
  const other = await connectPeer(state, socketPath);
  await authenticate(other, token, { agentKey: otherKey });
  const firstOnly = { type: 'tab-closed', tabId: 9, spaceId: 2 };
  const secondOnly = { type: 'tab-closed', tabId: 12, spaceId: 3 };
  const broadcast = { type: 'extension', connected: false };
  extension.send({ t: 'evt', agentKey, event: firstOnly });
  extension.send({ t: 'evt', agentKey: otherKey, event: secondOnly });
  extension.send({ t: 'evt', agentKey: null, event: broadcast });

  assert.deepEqual(await client.receive('evt'), { t: 'evt', event: firstOnly });
  assert.deepEqual(await other.receive('evt'), { t: 'evt', event: secondOnly });
  assert.deepEqual(await client.receive('evt'), { t: 'evt', event: broadcast });
  assert.deepEqual(await other.receive('evt'), { t: 'evt', event: broadcast });
});

test('creates the socket, its directory and token with private permissions', async (t) => {
  const { socketPath, home, token } = await startBroker(t);
  const socket = await stat(socketPath);
  assert.ok(socket.isSocket());
  assert.equal(socket.mode & 0o777, 0o600);
  assert.equal((await stat(dirname(socketPath))).mode & 0o777, 0o700);
  assert.equal((await stat(join(home, 'token'))).mode & 0o777, 0o600);
  assert.match(token, /^[0-9a-f]{64}$/);
});

test('tightens the permissions of a token already on disk', async (t) => {
  const existingToken = '12'.repeat(32);
  const { client, home, token } = await startBroker(t, async (state) => {
    const tokenPath = join(state, 'token');
    await writeFile(tokenPath, existingToken);
    await chmod(tokenPath, 0o644);
  });
  assert.equal(token, existingToken);
  assert.equal((await stat(join(home, 'token'))).mode & 0o777, 0o600);
  await authenticate(client, existingToken);
});

test('a second broker keeps its native port open and leaves the serving broker in place', async (t) => {
  const { state, socketPath, token, extension } = await startBroker(t);
  const contender = launchBroker(state);
  await within((async () => {
    while (!/another browser/i.test(contender.stderr())) {
      assert.equal(contender.child.exitCode, null, contender.stderr());
      await delay(20, undefined, { signal: t.signal });
    }
  })(), 'second broker reporting socket ownership');
  assert.equal(contender.child.exitCode, null);
  assert.equal(contender.child.stdout.readableEnded, false);

  const client = await connectPeer(state, socketPath);
  await authenticate(client, token);
  assert.partialDeepStrictEqual(await extension.receive('agent'), { agentKey, connected: true });
});

test('replaces a stale socket and accepts connections at the same path', async (t) => {
  const { client, token } = await startBroker(t, async (home, socketPath) => {
    await mkdir(dirname(socketPath), { mode: 0o700 });
    const server = createServer();
    await listen(server, join(home, 'idle.sock'));
    try {
      await rename(join(home, 'idle.sock'), socketPath);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => {
        if (error) reject(error);
        else resolve();
      }));
    }
    assert.ok((await stat(socketPath)).isSocket());
  });
  await authenticate(client, token);
});
