import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { newVersion, oldVersion, updateBroker } from './g5-broker.ts';
import type { UpdaterFactory } from './g5-broker.ts';
import { day, fakeGitHub, fakeVerifier, githubRelease, minute, now, releaseArchive } from './g5-fixtures.ts';

const updaterModule = '../../broker/updater.ts';
const load = async (): Promise<{ createUpdater: UpdaterFactory }> => import(updaterModule);

test('checks after 30 seconds and daily, sending only fixed request headers', async (t) => {
  const { createUpdater } = await load();
  const gitHub = fakeGitHub({ release: githubRelease(oldVersion) });
  const broker = await updateBroker(t, createUpdater, { github: gitHub });
  await broker.advance(29_999);
  assert.equal(gitHub.requests.length, 0);
  await broker.advance(1);
  assert.equal(gitHub.requests.length, 1);
  assert.match(gitHub.requests[0].url, /^https:\/\/api\.github\.com\/repos\/[^/]+\/browser-pact\/releases\/latest$/);
  assert.deepEqual(gitHub.requests[0].headers, {
    accept: 'application/vnd.github+json', 'user-agent': 'browser-pact-updater',
  });
  await broker.advance(day - minute);
  assert.equal(gitHub.requests.length, 1);
  await broker.advance(minute);
  assert.equal(gitHub.requests.length, 2);
  assert.equal(broker.readState().lastCheckAt, broker.time);
});

const declined: [string, Partial<ReturnType<typeof githubRelease>>, Record<string, unknown>?][] = [
  ['current version', { tag_name: 'v0.0.1' }],
  ['older version', { tag_name: 'v0.0.0' }],
  ['noncanonical tag', { tag_name: '0.0.2' }],
  ['draft', { draft: true }],
  ['prerelease flag', { prerelease: true }],
  ['prerelease tag', { tag_name: 'v0.0.2-rc.1' }],
  ['younger than six hours', { published_at: new Date(now - 6 * 60 * minute + minute).toISOString() }],
  ['missing tarball', { assets: githubRelease().assets.slice(1) }],
  ['missing bundle', { assets: githubRelease().assets.slice(0, 1) }],
  ['older than the highest version seen', {}, { highestSeen: '0.0.3' }],
  ['marked bad', {}, { badVersions: { '0.0.2': 2 } }],
];
for (const [name, changes, state] of declined) {
  test(`does not offer a release that is ${name}`, async (t) => {
    const { createUpdater } = await load();
    const gitHub = fakeGitHub({ release: { ...githubRelease(), ...changes }, tarball: releaseArchive() });
    const broker = await updateBroker(t, createUpdater, { github: gitHub, state, idle: false });
    await broker.advance(30_000);
    assert.equal(gitHub.requests.length, 1);
    assert.deepEqual(readdirSync(join(broker.home, 'versions')).sort(), ['.browser-pact-managed', oldVersion].sort());
  });
}

for (const [name, options, reason] of [
  ['development layout', { layout: 'dev' }, /dev|release/i],
  ['unsupported Node', { nodeVersion: '24.14.0' }, /node|sigstore/i],
  ['settings opt-out', { settings: { autoUpdate: false } }, /disabled|settings|autoUpdate/i],
] as const) {
  test(`leaves updates off for ${name} and reports the reason`, async (t) => {
    const { createUpdater } = await load();
    const broker = await updateBroker(t, createUpdater, options);
    await broker.advance(day);
    assert.deepEqual(broker.gitHub.requests, []);
    const off = broker.extension.messages.find((message) => message.t === 'update' && message.state === 'off');
    assert.ok(off);
    assert.match(String(off.reason), reason);
  });
}

test('verifies both assets in memory before staging a complete version, then waits for idle', async (t) => {
  const { createUpdater } = await load();
  const tarball = releaseArchive();
  const gitHub = fakeGitHub({ tarball });
  let verified = false;
  const broker = await updateBroker(t, createUpdater, {
    github: gitHub, idle: false, state: '{broken json', async verification(bundle) {
      assert.equal(gitHub.requests.length, 3);
      assert.deepEqual(readdirSync(join(broker.home, 'versions')).sort(), ['.browser-pact-managed', oldVersion].sort());
      verified = true;
      return fakeVerifier(bundle);
    },
  });
  assert.equal(existsSync(join(broker.home, 'versions', newVersion)), false);
  await broker.advance(30_000);
  assert.ok(verified);
  assert.ok(gitHub.requests.slice(1).every(({ redirect }) => redirect === 'manual'));
  const versionDir = join(broker.home, 'versions', newVersion);
  assert.equal(JSON.parse(readFileSync(join(versionDir, 'manifest.json'), 'utf8')).version, newVersion);
  assert.ok(existsSync(join(versionDir, 'broker.mjs')));
  assert.ok(existsSync(join(versionDir, '.browser-pact-managed')));
  assert.equal(readlinkSync(join(broker.home, 'current')), `versions/${oldVersion}`);
  assert.equal(broker.extension.messages.some(({ t }) => t === 'prepare'), false);
  assert.ok(broker.extension.messages.some(({ t, state }) => t === 'update' && state === 'waiting-for-idle'));
  await broker.advance(minute);
  assert.ok(broker.extension.messages.filter(({ t }) => t === 'idle?').length >= 2);
});

test('logs a verification failure, leaves the installation untouched and retries the next day', async (t) => {
  const { createUpdater } = await load();
  const broker = await updateBroker(t, createUpdater, {
    async verification() { throw new Error('fixture verification rejected'); },
  });
  await broker.advance(30_000);
  assert.ok(broker.logs.some((message) => /fixture verification rejected/.test(message)));
  assert.ok(broker.extension.messages.some(({ t, state }) => t === 'update' && state === 'failed'));
  assert.deepEqual(readdirSync(join(broker.home, 'versions')).sort(), ['.browser-pact-managed', oldVersion].sort());
  assert.equal(readlinkSync(join(broker.home, 'current')), `versions/${oldVersion}`);
  assert.equal(broker.gitHub.requests.length, 3);
  await broker.advance(day - minute);
  assert.equal(broker.gitHub.requests.length, 3);
  await broker.advance(minute);
  assert.equal(broker.gitHub.requests.length, 6);
});

test('an interrupted publish rename leaves no partial version visible to the launcher', async (t) => {
  const { createUpdater } = await load();
  const { rename } = await import('node:fs/promises');
  let failedRename = false;
  const broker = await updateBroker(t, createUpdater, {
    async rename(from, to) {
      if (to === join(broker.home, 'versions', newVersion)) {
        failedRename = true;
        throw Object.assign(new Error('fixture rename failure'), { code: 'EIO' });
      }
      return rename(from, to);
    },
  });
  await broker.advance(30_000);
  assert.ok(failedRename, 'the updater attempted to publish the staged version');
  assert.equal(existsSync(join(broker.home, 'versions', newVersion)), false);
  assert.equal(readlinkSync(join(broker.home, 'current')), `versions/${oldVersion}`);
  assert.equal(broker.extension.messages.some(({ t }) => t === 'prepare'), false);
});
