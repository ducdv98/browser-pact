import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readlinkSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { PROTOCOL_VERSION } from '../../shared/protocol.ts';
import { within } from './broker-wire.ts';
import { newVersion, oldVersion, updateBroker } from './g5-broker.ts';
import type { UpdaterFactory } from './g5-broker.ts';
import { day, minute } from './g5-fixtures.ts';

const updaterModule = '../../broker/updater.ts';
const switchModule = '../../broker/update-switch.ts';
const loadUpdater = async (): Promise<{ createUpdater: UpdaterFactory }> => import(updaterModule);
const loadSwitch = async (): Promise<{
  recoverInterruptedSwitch(options: { home: string; now: () => number }): Promise<void>;
  runUpdateWatchdog(options: {
    home: string; now: () => number; sleep: (milliseconds: number) => Promise<void>; ready: () => void;
  }): Promise<void>;
}> => import(switchModule);

const current = (home: string) => readlinkSync(join(home, 'current'));
const extensionVersion = (home: string) => JSON.parse(readFileSync(join(home, 'extension/release.json'), 'utf8')).version;
const attempts = (broker: Awaited<ReturnType<typeof updateBroker>>) =>
  broker.extension.messages.filter(({ t }) => t === 'prepare').length;

test('backs prepare refusals off for five minutes, thirty minutes, then until the next daily check', async (t) => {
  const { createUpdater } = await loadUpdater();
  const broker = await updateBroker(t, createUpdater);
  broker.extension.controls.prepared = false;
  await broker.advance(30_000);
  assert.equal(attempts(broker), 1);
  await broker.advance(4 * minute);
  assert.equal(attempts(broker), 1);
  await broker.advance(minute);
  assert.equal(attempts(broker), 2);
  await broker.advance(29 * minute);
  assert.equal(attempts(broker), 2);
  await broker.advance(minute);
  assert.equal(attempts(broker), 3);
  await broker.advance(day - 36 * minute);
  assert.equal(attempts(broker), 3);
  assert.equal(current(broker.home), `versions/${oldVersion}`);
  await broker.advance(minute);
  assert.equal(attempts(broker), 4);
});

test('a manual installation while the updater waits takes precedence', async (t) => {
  const { createUpdater } = await loadUpdater();
  const broker = await updateBroker(t, createUpdater, { idle: false });
  await broker.advance(30_000);
  const manual = '0.0.3';
  mkdirSync(join(broker.home, 'versions', manual));
  symlinkSync(`versions/${manual}`, join(broker.home, 'manual-current'));
  renameSync(join(broker.home, 'manual-current'), join(broker.home, 'current'));
  writeFileSync(join(broker.home, 'extension/release.json'), JSON.stringify({ version: manual }));
  broker.extension.controls.idle = true;
  await broker.advance(minute);
  assert.equal(current(broker.home), `versions/${manual}`);
  assert.equal(extensionVersion(broker.home), manual);
  assert.equal(attempts(broker), 0);
});

test('persists the switch before changing paths, waits for watchdog readiness and refuses Agent requests', async (t) => {
  const { createUpdater } = await loadUpdater();
  const started = Promise.withResolvers<void>();
  const watchdog = Promise.withResolvers<void>();
  const broker = await updateBroker(t, createUpdater, {
    startWatchdog() { started.resolve(); return watchdog.promise; },
  });
  const { peer, welcome } = await broker.connectAgent(PROTOCOL_VERSION - 1);
  assert.equal(welcome.protocol, PROTOCOL_VERSION - 1);
  const switching = broker.advance(30_000);
  try {
    await within(started.promise, 'watchdog start');
    assert.equal(broker.readState().switch.from, oldVersion);
    assert.equal(broker.readState().switch.to, newVersion);
    assert.equal(current(broker.home), `versions/${oldVersion}`);
    assert.equal(extensionVersion(broker.home), oldVersion);
    assert.ok(!broker.extension.messages.some(({ t }) => t === 'reload'));
    peer.send({ t: 'req', id: 1, op: 'spaces.list', args: {} });
    const reply = await peer.receive('res');
    assert.equal(reply.ok, false);
    const error = reply.error as { code: string; message: string };
    assert.equal(error.code, 'EXTENSION_NOT_CONNECTED');
    assert.equal(error.message, 'browser-pact is installing an update and restarts in a few seconds. Retry then.');
  } finally {
    watchdog.resolve();
    await switching;
  }
  assert.equal(current(broker.home), `versions/${newVersion}`);
  assert.equal(extensionVersion(broker.home), newVersion);
  assert.ok(broker.extension.messages.some(({ t }) => t === 'reload'));
});

test('reload declined by the extension rolls back both paths immediately', async (t) => {
  const { createUpdater } = await loadUpdater();
  const broker = await updateBroker(t, createUpdater);
  broker.extension.controls.declineReload = true;
  await broker.advance(30_000);
  assert.ok(broker.extension.messages.some(({ t }) => t === 'reload'));
  assert.equal(current(broker.home), `versions/${oldVersion}`);
  assert.equal(extensionVersion(broker.home), oldVersion);
  assert.equal(broker.readState().badVersions[newVersion], 1);
});

test('watchdog uses the new Broker start and rolls back, and two failures exclude the version', async (t) => {
  const { createUpdater } = await loadUpdater();
  const { runUpdateWatchdog } = await loadSwitch();
  const broker = await updateBroker(t, createUpdater);
  await broker.advance(30_000);
  const switchedAt = broker.time;
  let watchdogTime = switchedAt;
  let ready = false;
  await runUpdateWatchdog({
    home: broker.home,
    now: () => watchdogTime,
    ready() { ready = true; },
    async sleep(ms) {
      const startedAt = switchedAt + 45_000;
      if (watchdogTime < startedAt && watchdogTime + ms >= startedAt) {
        writeFileSync(join(broker.home, 'run', `started-${newVersion}`), String(startedAt));
      }
      watchdogTime += ms;
    },
  });
  assert.ok(ready);
  assert.ok(watchdogTime >= switchedAt + 105_000 && watchdogTime <= switchedAt + 180_000);
  assert.equal(current(broker.home), `versions/${oldVersion}`);
  assert.equal(extensionVersion(broker.home), oldVersion);
  assert.equal(broker.readState().badVersions[newVersion], 1);
  await broker.advance(day);
  assert.equal(current(broker.home), `versions/${newVersion}`);
  watchdogTime = broker.time;
  await runUpdateWatchdog({
    home: broker.home,
    now: () => watchdogTime,
    ready() {},
    async sleep(ms) { watchdogTime += ms; },
  });
  assert.equal(broker.readState().badVersions[newVersion], 2);
  await broker.advance(day);
  assert.equal(current(broker.home), `versions/${oldVersion}`);
  assert.equal(attempts(broker), 2);
});

test('launcher recovery rolls back an expired unconfirmed switch and is safe to rerun', async (t) => {
  const { createUpdater } = await loadUpdater();
  const { recoverInterruptedSwitch } = await loadSwitch();
  const broker = await updateBroker(t, createUpdater);
  await broker.advance(30_000);
  assert.equal(current(broker.home), `versions/${newVersion}`);
  await recoverInterruptedSwitch({ home: broker.home, now: () => broker.time + 10_000 });
  assert.equal(current(broker.home), `versions/${newVersion}`);
  const expired = { home: broker.home, now: () => broker.time + 181_000 };
  await recoverInterruptedSwitch(expired);
  await recoverInterruptedSwitch(expired);
  assert.equal(current(broker.home), `versions/${oldVersion}`);
  assert.equal(extensionVersion(broker.home), oldVersion);
  assert.equal(broker.readState().badVersions[newVersion], 1);
  assert.ok(existsSync(join(broker.home, 'versions', oldVersion)));
});

test('the restarted Broker confirms only a matching extension and prunes versions before the previous one', async (t) => {
  const { createUpdater } = await loadUpdater();
  const broker = await updateBroker(t, createUpdater);
  const older = join(broker.home, 'versions/0.0.0');
  mkdirSync(older);
  writeFileSync(join(older, '.browser-pact-managed'), '');
  await broker.advance(30_000);
  await broker.restart(newVersion);
  broker.ready(oldVersion);
  await broker.runDue();
  assert.ok(broker.readState().switch, 'a mismatched extension leaves the switch unconfirmed');
  assert.ok(existsSync(older));
  broker.ready(newVersion);
  await broker.runDue();
  assert.ok(!broker.readState().switch);
  assert.ok(!existsSync(older));
  assert.ok(existsSync(join(broker.home, 'versions', oldVersion)));
  assert.equal(current(broker.home), `versions/${newVersion}`);
});

test('a command in flight prevents switching even when the extension reports idle', async (t) => {
  const { createUpdater } = await loadUpdater();
  const broker = await updateBroker(t, createUpdater);
  const { peer } = await broker.connectAgent();
  const requested = Promise.withResolvers<number>();
  const send = broker.extension.native.send;
  broker.extension.native.send = (message) => {
    if (message.t === 'req') requested.resolve(Number(message.id));
    return send(message);
  };
  peer.send({ t: 'req', id: 1, op: 'spaces.list', args: {} });
  const id = await within(requested.promise, 'command forwarded to extension');
  await broker.advance(30_000);
  assert.equal(attempts(broker), 0);
  assert.equal(current(broker.home), `versions/${oldVersion}`);
  broker.extension.send({ t: 'res', id, ok: true, result: { spaces: [] } });
  assert.equal((await peer.receive('res')).ok, true);
  await broker.advance(minute);
  assert.equal(attempts(broker), 1);
});
