import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { FIREFOX_EXTENSION_ID, NATIVE_HOST_NAME } from '../../shared/identity.ts';
import { PROTOCOL_VERSION } from '../../shared/protocol.ts';
import { connectPeer, temporaryHome, within } from '../unit/broker-wire.ts';
import { brokerControl, holderEntry, holderPeer, launch, nativeEntry, until } from '../unit/firefox-fixture.ts';

test('Firefox starts the installed extension’s Broker, which can use the holder after a restart', { timeout: 50_000 }, async (t) => {
  const executable = process.env.BROWSER_PACT_FIREFOX;
  assert.ok(executable, 'Set BROWSER_PACT_FIREFOX to the Firefox executable.');
  const state = temporaryHome(t);
  const userHome = join(state.home, 'home');
  const manifestDirectory = join(userHome, '.mozilla/native-messaging-hosts');
  const launcher = join(userHome, 'broker');
  const control = await brokerControl(state);
  await mkdir(manifestDirectory, { recursive: true });
  await writeFile(launcher, `#!/bin/sh\nexec "${process.execPath}" "${nativeEntry}" "$@"\n`, { mode: 0o700 });
  await writeFile(join(manifestDirectory, NATIVE_HOST_NAME + '.json'), JSON.stringify({
    name: NATIVE_HOST_NAME, description: 'browser-pact test Broker', path: launcher, type: 'stdio',
    allowed_extensions: [FIREFOX_EXTENSION_ID],
  }));
  const profile = join(state.home, 'firefox-profile');
  await mkdir(profile);
  await writeFile(join(profile, 'user.js'), 'user_pref("browser.shell.checkDefaultBrowser", false);\n');

  let nextBroker = control.next();
  void nextBroker.catch(() => {});
  const holder = launch(state, holderEntry, {
    HOME: userHome,
    XDG_CONFIG_HOME: join(userHome, '.config'),
    XDG_CACHE_HOME: join(userHome, '.cache'),
    XDG_DATA_HOME: join(userHome, '.local/share'),
    BROWSER_PACT_FIREFOX: executable,
    TEST_FIREFOX_BROKER_SOCKET: control.path,
  });
  const status = await holderPeer(state, t.signal);
  status.send({ t: 'status' });
  assert.deepEqual(await status.receive(undefined, 30_000), { t: 'status', ready: true });

  let lastPid: number | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    const trusted = await nextBroker;
    const { pid } = await trusted.receive('started');
    assert.ok(typeof pid === 'number' && pid !== lastPid);
    lastPid = pid;
    const agent = await connectPeer(state, join(state.home, 'run', 'broker.sock'));
    agent.send({
      t: 'hello', protocol: PROTOCOL_VERSION, agentKey: 'firefox-smoke',
      token: (await readFile(join(state.home, 'token'), 'utf8')).trim(),
    });
    const welcome = await agent.receive('welcome');
    assert.deepEqual(welcome.browser, { key: 'firefox', name: 'Firefox' });
    if (!welcome.extensionReady) {
      assert.deepEqual((await agent.receive('evt')).event, { type: 'extension', connected: true });
    }
    trusted.send({ id: 1, method: 'browsingContext.getTree', params: { maxDepth: 0 } });
    const result = await trusted.receive('result');
    assert.partialDeepStrictEqual(result, { id: 1, ok: true });
    const { contexts } = result.result as { contexts: Array<{ context: string }> };
    assert.ok(contexts[0]?.context);
    if (attempt === 0) {
      nextBroker = control.next();
      void nextBroker.catch(() => {});
      process.kill(pid, 'SIGTERM');
      await within(trusted.closed, 'first Broker to exit');
    } else {
      trusted.send({ id: 2, method: 'browser.close', params: {} });
    }
  }
  const exit = await within(holder.exited, 'holder exit after Firefox closes', 10_000);
  assert.equal(exit.code, 0, exit.stderr);
  await until(async () => {
    try {
      process.kill(lastPid!, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') return true;
      throw error;
    }
  }, 'Firefox’s Broker to exit', t.signal);
});
