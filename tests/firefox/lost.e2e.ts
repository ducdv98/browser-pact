import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { jsonLines, within } from '../unit/broker-wire.ts';
import { firefoxSecret, until } from '../unit/firefox-fixture.ts';
import { FIREFOX_EXTENSION_ID } from '../../shared/identity.ts';
import { centre } from './control-fixture.ts';
import { setup } from './setup.ts';
import type { Setup } from './setup.ts';

async function shieldComesDown(s: Setup) {
  await s.site.shield('down');
  s.site.log.length = 0;
  await s.person.click(centre(s.site.place('button')));
  assert.ok((await s.site.settled()).log.includes('top click'), 'the Person’s click did not reach the page');
}

test('If the Broker is lost, the Shield comes down', { timeout: 90_000 }, async (t) => {
  const s = await setup(t);
  const { broker } = await s.harness.processes();
  // It would start again at once, and the Space would stay with the Person.
  process.kill(broker, 'SIGKILL');
  await shieldComesDown(s);
});

test('If the Session holder is lost, the Shield comes down and the Person and Agent are told to restart Firefox', { timeout: 90_000 }, async (t) => {
  const s = await setup(t);
  const { holder, browser } = await s.harness.processes();
  const waiting = s.agent.call('browser_navigate', { tabId: s.space.tabId, url: s.site.url, waitFor: '#never' });
  await delay(1_000);
  await s.site.shield('up');
  try {
    process.kill(holder, 'SIGKILL');
    const reply = await waiting;
    assert.equal(reply.isError, true);
    assert.match(reply.text, /restart Firefox/i);
    await shieldComesDown(s);
    const refused = await s.agent.call('spaces_list');
    assert.equal(refused.isError, true, refused.text);
  } finally {
    // Nothing else ends a Firefox whose holder is gone.
    process.kill(-browser, 'SIGTERM');
    await until(async () => {
      try { process.kill(browser, 0); } catch { return true; }
    }, 'Firefox to exit', AbortSignal.timeout(5_000));
  }
});

test('If the extension is lost, the Shield comes down', { timeout: 90_000 }, async (t) => {
  const s = await setup(t);
  const { broker, browser } = await s.harness.processes();
  // The Broker must not hear that this takes its place at the holder, which alone would take the Shield down.
  process.kill(broker, 'SIGSTOP');
  try {
    const socket = createConnection(join(s.harness.stateFolder, 'run', 'firefox-holder.sock'));
    t.after(() => socket.destroy());
    await within(once(socket, 'connect'), 'the holder socket');
    const holder = jsonLines(socket);
    holder.send({ t: 'hello', secret: await firefoxSecret(browser) });
    assert.partialDeepStrictEqual(await holder.receive(), { t: 'welcome' });
    holder.send({ t: 'command', id: 1, method: 'webExtension.uninstall', params: { extension: FIREFOX_EXTENSION_ID } });
    assert.partialDeepStrictEqual(await holder.receive(), { t: 'result', id: 1, ok: true });
    await shieldComesDown(s);
  } finally {
    process.kill(broker, 'SIGCONT');
  }
});
