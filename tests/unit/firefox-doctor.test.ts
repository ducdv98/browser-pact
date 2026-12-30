import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runDoctor } from '../../broker/doctor.ts';
import { runInstall } from '../../broker/install.ts';
import { jsonLines, listen } from './broker-wire.ts';
import { fakeFirefoxAt, firefoxArchive, firefoxFolders, holdProfile } from './firefox-install-fixtures.ts';

const linux = process.platform === 'linux' ? {} : { skip: 'Firefox is supported on Linux only.' };

async function fixture(t: TestContext, version?: string) {
  const { home, userHome, checkout, directory, manifest } = firefoxFolders(t);
  const env: NodeJS.ProcessEnv = {
    PATH: '/usr/bin:/bin', DISPLAY: ':0', BROWSER_PACT_FIREFOX: await fakeFirefoxAt(directory, version),
  };
  const installed = await runInstall(['--home', home, '--browser', 'firefox', '--no-mcp-config'],
    { platform: 'linux', userHome, env, checkout, releaseArchive: firefoxArchive() });
  assert.equal(installed.exitCode, 0, installed.stderr);
  symlinkSync(fileURLToPath(new URL('../../node_modules', import.meta.url)), join(checkout, 'node_modules'));
  const context = { platform: 'linux', nodeVersion: '24.15.0', userHome, checkout, env };
  const run = (...args: string[]) => runDoctor(['--home', home, ...args], context);
  return { run, home, manifest, context, directory };
}

async function holder(t: TestContext, home: string, status: object) {
  const server = createServer((socket) => {
    const peer = jsonLines(socket);
    void peer.receive('status').then(() => peer.send({ t: 'status', ...status })).catch(() => peer.destroy());
  });
  mkdirSync(join(home, 'run'), { recursive: true });
  await listen(server, join(home, 'run/firefox-holder.sock'));
  t.after(() => new Promise<void>((done) => server.close(() => done())));
}

test('doctor checks a Firefox installation, without --browser too', linux, async (t) => {
  const { run } = await fixture(t);
  for (const args of [['--browser', 'firefox'], []]) {
    const result = await run(...args);
    assert.equal(result.exitCode, 0, result.stdout);
    assert.match(result.stdout, /ok +Firefox: Firefox 162\.0\.2/);
    assert.match(result.stdout, /ok +Native host:/);
    assert.match(result.stdout, /ok +Session holder: not running/);
    assert.doesNotMatch(result.stdout, /Chrome|Extension connected/);
  }
});

test('doctor refuses a Firefox older than 162', linux, async (t) => {
  const { run } = await fixture(t, '161.0');
  const result = await run();
  assert.equal(result.exitCode, 1);
  assert.match(result.stdout, /fail Firefox: Firefox 161\.0 .*162 or later/);
});

test('doctor says what is missing and how to get it', linux, async (t) => {
  const { run, home, manifest, context } = await fixture(t);
  rmSync(manifest);
  rmSync(join(home, 'extension-firefox'), { recursive: true });
  context.env.BROWSER_PACT_FIREFOX = '/nonexistent/firefox';
  const result = await run();
  assert.equal(result.exitCode, 1);
  assert.match(result.stdout, /fail Firefox: .*not found.*BROWSER_PACT_FIREFOX/);
  assert.match(result.stdout, /fail Native host: .*install:host -- --browser firefox/);
  assert.match(result.stdout, /fail Extension files: .*install:host -- --browser firefox/);
});

test('doctor warns of a Snap Firefox', linux, async (t) => {
  const { run, context, directory } = await fixture(t);
  const shim = join(directory, 'firefox');
  writeFileSync(shim, '#!/bin/sh\n[ "$1" = --version ] && echo "Mozilla Firefox 163.0" && exit\nexec /snap/bin/firefox "$@"\n', { mode: 0o700 });
  context.env.BROWSER_PACT_FIREFOX = shim;
  const result = await run();
  assert.equal(result.exitCode, 1);
  assert.match(result.stdout, /fail Firefox: .*Snap/);
});

test('doctor reports the Session holder, and a failed one', linux, async (t) => {
  const { run, home } = await fixture(t);
  await holder(t, home, { ready: false, error: 'The Firefox session was lost. Close and restart Firefox.' });
  const result = await run();
  assert.equal(result.exitCode, 1);
  assert.match(result.stdout, /fail Session holder: .*session was lost/);
});

test('doctor reports a running holder whose Broker is not there', linux, async (t) => {
  const { run, home } = await fixture(t);
  await holder(t, home, { ready: true });
  const result = await run();
  assert.equal(result.exitCode, 1);
  assert.match(result.stdout, /ok +Session holder: running/);
  assert.match(result.stdout, /fail Extension connected/);
});

test('doctor tells a sign-in window from a Firefox that browser-pact lost', linux, async (t) => {
  const { run, home } = await fixture(t);
  const profile = join(home, 'firefox-profile');
  await holdProfile(t, profile, ['--no-remote', '--profile', profile]);
  const open = await run();
  assert.equal(open.exitCode, 0, open.stdout);
  assert.match(open.stdout, /ok +Session holder: not running; the profile is open.*close that window/);
});

test('doctor fails when a remote-controlled Firefox has no holder', linux, async (t) => {
  const { run, home } = await fixture(t);
  const profile = join(home, 'firefox-profile');
  await holdProfile(t, profile, ['--no-remote', '--profile', profile, '--remote-debugging-port', '0']);
  const result = await run();
  assert.equal(result.exitCode, 1);
  assert.match(result.stdout, /fail Session holder: .*restart Firefox/);
});

test('doctor wants the extension of a release in the state folder, not the build of the checkout', linux, async (t) => {
  const { run, home, context } = await fixture(t);
  rmSync(join(home, 'extension-firefox'), { recursive: true });
  mkdirSync(join(context.checkout, 'dist/extension-firefox'), { recursive: true });
  writeFileSync(join(context.checkout, 'dist/extension-firefox/manifest.json'), '{}');
  const result = await run();
  assert.equal(result.exitCode, 1);
  assert.match(result.stdout, /fail Extension files:/);
});

test('doctor fails a browser-pact profile that is a link or a file', linux, async (t) => {
  const { run, home, directory } = await fixture(t);
  const profile = join(home, 'firefox-profile');
  for (const make of [() => symlinkSync(directory, profile), () => writeFileSync(profile, '')]) {
    rmSync(profile, { recursive: true, force: true });
    make();
    assert.match((await run()).stdout, /fail Profile:/);
  }
});

test('every next step of doctor names Firefox and the state folder', linux, async (t) => {
  const { run, home, manifest } = await fixture(t);
  for (const path of [manifest, join(home, 'token'), join(home, 'settings.json')]) rmSync(path);
  rmSync(join(home, 'extension-firefox'), { recursive: true });
  rmSync(join(home, 'firefox-profile'), { recursive: true });
  const { stdout } = await run('--browser', 'firefox');
  const steps = [...stdout.matchAll(/npm run install:host[^`]*/g)].map(([command]) => command);
  assert.equal(steps.length, 5, stdout);
  for (const step of steps) assert.equal(step, `npm run install:host -- --browser firefox --home ${home}`);
});

test('doctor fails a native host manifest of another state folder', linux, async (t) => {
  const { run, manifest } = await fixture(t);
  writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, 'utf8')), path: process.execPath }));
  const result = await run();
  assert.equal(result.exitCode, 1);
  assert.match(result.stdout, /fail Native host: .*another state folder/);
});
