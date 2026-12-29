import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { temporaryHome, within } from './broker-wire.ts';
import { browserRecords, fakeFirefox, firefoxSecret, holderEntry, holderPeer, launch, linux, until } from './firefox-fixture.ts';

test('the holder starts its own profile, takes the only session, installs the build and exits with Firefox', linux, async (t) => {
  const state = temporaryHome(t);
  const env = { BROWSER_PACT_FIREFOX: await fakeFirefox(state) };
  const holder = launch(state, holderEntry, env);
  const status = await holderPeer(state, t.signal);
  status.send({ t: 'status' });
  assert.deepEqual(await status.receive(), { t: 'status', ready: true });
  const duplicate = launch(state, holderEntry, env);
  assert.equal((await within(duplicate.exited, 'duplicate holder exit')).code, 0);
  const [browser, session, install, extra] = await browserRecords(state.home);
  assert.equal(extra, undefined);
  assert.deepEqual(session, { method: 'session.new', params: { capabilities: { alwaysMatch: { unhandledPromptBehavior: { default: 'ignore' } } } } });
  assert.equal(install.method, 'webExtension.install');
  assert.equal(install.params.extensionData.type, 'path');
  assert.match(install.params.extensionData.path, /\/dist\/extension-firefox$/);
  assert.ok((await stat(join(state.home, 'firefox-profile'))).isDirectory());
  assert.equal((await stat(join(state.home, 'run/firefox-holder.sock'))).mode & 0o777, 0o600);

  const other = new WebSocket(browser.endpoint + '/session');
  state.defer(() => other.close());
  await within(once(other, 'open'), 'second connection');
  const reply = once(other, 'message');
  other.send(JSON.stringify({ id: 1, method: 'session.new', params: { capabilities: {} } }));
  const [message] = await within(reply, 'session refusal');
  assert.partialDeepStrictEqual(JSON.parse(message.data), { type: 'error', error: 'session not created' });
  other.close();

  process.kill(browser.pid, 'SIGTERM');
  assert.equal((await within(holder.exited, 'holder exit')).code, 0);
});

test('the holder accepts the inherited secret, rejects other peers and allows a restarted broker', linux, async (t) => {
  const state = temporaryHome(t);
  const env = { BROWSER_PACT_FIREFOX: await fakeFirefox(state) };
  const holder = launch(state, holderEntry, env);
  const status = await holderPeer(state, t.signal);
  status.send({ t: 'status' });
  assert.deepEqual(await status.receive(), { t: 'status', ready: true });
  const [browser] = await browserRecords(state.home);
  const secret = await firefoxSecret(browser.pid);
  const path = (pid: number) => readFile(`/proc/${pid}/cmdline`);
  assert.ok(!(await path(browser.pid)).includes(secret), 'Secret in Firefox’s command line.');
  assert.ok(!(await path(holder.child.pid!)).includes(secret), 'Secret in holder command line.');
  for (const file of await readdir(state.home, { recursive: true, withFileTypes: true })) {
    if (file.isFile()) {
      assert.ok(!(await readFile(join(file.parentPath, file.name))).includes(secret), 'Secret in a state file.');
    }
  }

  for (const proof of [{}, { secret: '0'.repeat(64) }]) {
    const rejected = await holderPeer(state, t.signal);
    rejected.send({ t: 'hello', ...proof });
    rejected.send({ t: 'command', id: 1, method: 'browsingContext.getTree', params: {} });
    await within(rejected.closed, 'unauthenticated connection closing');
  }
  assert.equal((await browserRecords(state.home)).length, 3);

  for (let restart = 0; restart < 2; restart++) {
    const broker = await holderPeer(state, t.signal);
    broker.send({ t: 'hello', secret });
    assert.deepEqual(await broker.receive(), { t: 'welcome' });
    broker.send({ t: 'command', id: 9, method: 'browsingContext.getTree', params: {} });
    assert.deepEqual(await broker.receive(), {
      t: 'result', id: 9, ok: true, result: { contexts: [{ context: 'first-tab', url: 'about:blank' }] },
    });
    broker.destroy();
    await broker.closed;
  }
  process.kill(browser.pid, 'SIGTERM');
  const { stdout, stderr } = await within(holder.exited, 'holder exit');
  assert.ok(!stdout.includes(secret) && !stderr.includes(secret), 'Secret in holder output.');

  launch(state, holderEntry, env);
  const next = await holderPeer(state, t.signal);
  next.send({ t: 'status' });
  assert.deepEqual(await next.receive(), { t: 'status', ready: true });
  const launches = (await browserRecords(state.home)).filter(({ pid }) => pid);
  assert.equal(launches.length, 2);
  assert.ok(await firefoxSecret(launches[1].pid) !== secret, 'Firefox inherited a reused secret.');
  const previous = await holderPeer(state, t.signal);
  previous.send({ t: 'hello', secret });
  await within(previous.closed, 'previous session secret rejected');
});

test('the decision record explains the holder and its local trust boundary', async () => {
  const adr = await readFile(new URL('../../docs/adr/0003-firefox-session-holder.md', import.meta.url), 'utf8');
  for (const requirement of [/separate process/i, /loopback/i, /random secret/i, /environment/i, /same user/i]) {
    assert.match(adr, requirement);
  }
});

test('the holder ends surviving group members that inherit Firefox pipes after Firefox exits', linux, async (t) => {
  const state = temporaryHome(t);
  const holder = launch(state, holderEntry, {
    BROWSER_PACT_FIREFOX: await fakeFirefox(state), TEST_FIREFOX_BEHAVIOR: 'inherited-pipes',
  });
  const status = await holderPeer(state, t.signal);
  status.send({ t: 'status' });
  assert.deepEqual(await status.receive(), { t: 'status', ready: true });
  const [{ workerPid }, browser] = await browserRecords(state.home);
  state.defer(() => {
    try {
      process.kill(-browser.pid, 'SIGKILL');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
    }
  });

  process.kill(browser.pid, 'SIGTERM');
  assert.equal((await within(holder.exited, 'holder exit with inherited pipes', 4_000)).code, 0);
  await until(async () => {
    try {
      const stat = await readFile(`/proc/${workerPid}/stat`, 'utf8');
      if (stat.slice(stat.lastIndexOf(') ') + 2).startsWith('Z ')) return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
      throw error;
    }
  }, 'the surviving Firefox group member to terminate', t.signal);
});

test('child process debug logging keeps the secret out of holder and descendant output', linux, async (t) => {
  const state = temporaryHome(t);
  const holder = launch(state, holderEntry, {
    BROWSER_PACT_FIREFOX: await fakeFirefox(state), NODE_DEBUG: 'child_process',
    TEST_FIREFOX_BEHAVIOR: 'debug-spawn',
  });
  const status = await holderPeer(state, t.signal);
  status.send({ t: 'status' });
  assert.deepEqual(await status.receive(), { t: 'status', ready: true });
  const [probe, browser] = await browserRecords(state.home);
  const secret = await firefoxSecret(browser.pid);
  process.kill(browser.pid, 'SIGTERM');
  const { stderr } = await within(holder.exited, 'debug-enabled holder exit');
  assert.equal(stderr.includes(secret), false, 'Holder spawn diagnostics exposed the secret.');
  assert.equal(probe.descendantLoggedSecret, false, 'Descendant spawn diagnostics exposed the secret.');
});
