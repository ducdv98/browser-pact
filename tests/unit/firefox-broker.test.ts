import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { connectFirefoxHolder } from '../../broker/firefox-holder.ts';
import { PROTOCOL_VERSION } from '../../shared/protocol.ts';
import { connectPeer, nativePeer, temporaryHome, within } from './broker-wire.ts';
import { brokerControl, browserRecords, fakeFirefox, firefoxSecret, holderEntry, holderPeer, launch, linux, nativeEntry } from './firefox-fixture.ts';

test('the broker reconnects and forwards only calls made by its own code', linux, async (t) => {
  const state = temporaryHome(t);
  launch(state, holderEntry, { BROWSER_PACT_FIREFOX: await fakeFirefox(state) });
  const status = await holderPeer(state, t.signal);
  status.send({ t: 'status' });
  assert.deepEqual(await status.receive(), { t: 'status', ready: true });
  const [browser] = await browserRecords(state.home);
  const secret = await firefoxSecret(browser.pid);
  const control = await brokerControl(state);
  const method = 'browsingContext.getTree';

  for (let attempt = 0; attempt < 2; attempt++) {
    const nextBroker = control.next();
    const broker = launch(state, nativeEntry, {
      BROWSER_PACT_FIREFOX_HOLDER_SECRET: secret, TEST_FIREFOX_BROKER_SOCKET: control.path,
    }, true);
    const extension = nativePeer(broker.child.stdout, broker.child.stdin);
    const trusted = await nextBroker;
    await trusted.receive('started');
    extension.send({ t: 'ready', extensionVersion: '0.0.0', protocol: PROTOCOL_VERSION, layout: 'dev' });
    await extension.receive('features');
    const agent = await connectPeer(state, join(state.home, 'run', 'broker.sock'));
    agent.send({
      t: 'hello', protocol: PROTOCOL_VERSION, agentKey: 'agent-firefox',
      token: (await readFile(join(state.home, 'token'), 'utf8')).trim(),
    });
    await agent.receive('welcome');

    agent.send({ t: 'req', id: 10, op: 'firefox.command', args: { method, params: {} } });
    assert.partialDeepStrictEqual(await agent.receive('res'), {
      id: 10, ok: false, error: { code: 'BAD_REQUEST' },
    });
    agent.send({ t: 'req', id: 11, op: 'spaces.list', args: { method, params: {} } });
    const request = await extension.receive('req');
    // An extension message carrying a real pending request ID still cannot invoke the holder.
    extension.send({ t: 'command', id: request.id, method, params: {} });
    extension.send({ t: 'res', id: request.id, ok: true, result: { method, params: {} } });
    assert.partialDeepStrictEqual(await agent.receive('res'), { id: 11, ok: true });

    // A refused BiDi request and the following successful one must reach the right caller.
    trusted.send({ id: 12, method: 'unknown.command', params: {} });
    assert.partialDeepStrictEqual(await trusted.receive('result'), { id: 12, ok: false, error: 'unknown command: Command unavailable.' });
    trusted.send({ id: 13, method, params: {} });
    assert.deepEqual(await trusted.receive('result'), {
      t: 'result', id: 13, ok: true, result: { contexts: [{ context: 'first-tab', url: 'about:blank' }] },
    });
    assert.deepEqual((await browserRecords(state.home)).slice(3).map(({ method }) => method),
      Array.from({ length: attempt + 1 }, () => ['unknown.command', method]).flat());
    broker.child.stdin.end();
    const { stderr } = await within(broker.exited, 'broker exit');
    assert.ok(!stderr.includes(secret), 'Secret in broker output.');
  }
});

test('a replacement broker connects while the old holder socket is still open', linux, async (t) => {
  const state = temporaryHome(t);
  launch(state, holderEntry, { BROWSER_PACT_FIREFOX: await fakeFirefox(state) });
  const status = await holderPeer(state, t.signal);
  status.send({ t: 'status' });
  assert.deepEqual(await status.receive(), { t: 'status', ready: true });
  const [browser] = await browserRecords(state.home);
  const secret = await firefoxSecret(browser.pid);
  const previous = await holderPeer(state, t.signal);
  previous.send({ t: 'hello', secret });
  assert.deepEqual(await previous.receive(), { t: 'welcome' });

  const control = await brokerControl(state);
  const next = control.next();
  const broker = launch(state, nativeEntry, {
    BROWSER_PACT_FIREFOX_HOLDER_SECRET: secret, TEST_FIREFOX_BROKER_SOCKET: control.path,
  }, true);
  const extension = nativePeer(broker.child.stdout, broker.child.stdin);
  state.defer(() => { broker.child.stdin.end(); });
  const trusted = await next;
  await trusted.receive('started');
  extension.send({ t: 'ready', extensionVersion: '0.0.0', protocol: PROTOCOL_VERSION, layout: 'dev' });
  await extension.receive('features');
  for (const id of [1, 2]) {
    trusted.send({ id, method: 'browsingContext.getTree', params: {} });
    assert.partialDeepStrictEqual(await trusted.receive('result'), { id, ok: true });
    await within(previous.closed, 'the superseded broker socket to close');
  }
});

test('an oversized BiDi reply fails only its request with a size error', linux, async (t) => {
  const state = temporaryHome(t);
  launch(state, holderEntry, { BROWSER_PACT_FIREFOX: await fakeFirefox(state) });
  const status = await holderPeer(state, t.signal);
  status.send({ t: 'status' });
  assert.deepEqual(await status.receive(), { t: 'status', ready: true });
  const [browser] = await browserRecords(state.home);
  const secret = await firefoxSecret(browser.pid);

  const control = await brokerControl(state);
  const next = control.next();
  const broker = launch(state, nativeEntry, {
    BROWSER_PACT_FIREFOX_HOLDER_SECRET: secret, TEST_FIREFOX_BROKER_SOCKET: control.path,
  }, true);
  const extension = nativePeer(broker.child.stdout, broker.child.stdin);
  state.defer(() => { broker.child.stdin.end(); });
  const trusted = await next;
  await trusted.receive('started');
  extension.send({ t: 'ready', extensionVersion: '0.0.0', protocol: PROTOCOL_VERSION, layout: 'dev' });
  await extension.receive('features');

  trusted.send({ id: 1, method: 'script.evaluate', params: {} });
  const failure = await trusted.receive('result');
  assert.partialDeepStrictEqual(failure, { id: 1, ok: false });
  assert.match(String(failure.error), /Firefox command reply exceeds 4 MiB/);

  trusted.send({ id: 2, method: 'browsingContext.getTree', params: {} });
  assert.partialDeepStrictEqual(await trusted.receive('result'), { id: 2, ok: true });
});

test('the broker reports a Firefox command deadline as TIMEOUT', linux, async (t) => {
  const state = temporaryHome(t);
  const clock = join(state.home, 'clock.mjs');
  await writeFile(clock, `
    const timeout = AbortSignal.timeout;
    AbortSignal.timeout = (ms) => timeout(ms === 60_000 ? 50 : ms);
  `);
  launch(state, holderEntry, {
    BROWSER_PACT_FIREFOX: await fakeFirefox(state), TEST_FIREFOX_BEHAVIOR: 'command-timeout',
    NODE_OPTIONS: '--import=' + clock,
  });
  const status = await holderPeer(state, t.signal);
  status.send({ t: 'status' });
  assert.deepEqual(await status.receive(), { t: 'status', ready: true });
  const [browser] = await browserRecords(state.home);
  const broker = connectFirefoxHolder(state.home, await firefoxSecret(browser.pid));
  state.defer(() => { broker.close(); });

  await assert.rejects(within(broker.command('script.callFunction', {}), 'command deadline'), {
    code: 'TIMEOUT', message: /Firefox did not answer before the deadline/,
  });
  assert.deepEqual(await broker.command('browsingContext.getTree', {}), {
    contexts: [{ context: 'first-tab', url: 'about:blank' }],
  });
});
