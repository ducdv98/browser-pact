import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { installFolders } from './g5-fixtures.ts';

const isolatedModule = '../../scripts/isolated-chrome.ts';
const load = async (): Promise<{
  runIsolated(argv: string[], context: {
    platform: string; userHome: string; env: NodeJS.ProcessEnv; checkout: string; readyTimeoutMs?: number;
  }): Promise<number | null>;
  planIsolated(argv: string[], context: { platform: string; userHome: string; env: NodeJS.ProcessEnv; checkout: string }): {
    profile: string; state: string; hostDir: string; env: NodeJS.ProcessEnv;
  };
}> => import(isolatedModule);

test('plans a profile and state folder of its own, with Brave folders kept inside the profile on Linux', async (t) => {
  const { planIsolated } = await load();
  const { userHome, checkout, directory } = installFolders(t);
  const brave = join(directory, 'brave');
  writeFileSync(brave, '#!/bin/sh\n');
  chmodSync(brave, 0o700);
  const env = { BRAVE_PATH: brave, BROWSER_PACT_ISOLATED_HOME: join(directory, 'isolated') };
  const plan = planIsolated(['demo', '--browser', 'brave'], { platform: 'linux', userHome, env, checkout });
  assert.ok(plan.profile.startsWith(join(directory, 'isolated', 'demo')));
  assert.ok(plan.state.startsWith(join(directory, 'isolated', 'demo')));
  assert.ok(plan.hostDir.startsWith(plan.profile));
  assert.ok(plan.env.XDG_CONFIG_HOME?.startsWith(plan.profile));
});

test('refuses isolated Brave on macOS and invalid names', async (t) => {
  const { planIsolated } = await load();
  const { userHome, checkout } = installFolders(t);
  assert.throws(() => planIsolated(['demo', '--browser', 'brave'], { platform: 'darwin', userHome, env: {}, checkout }), /Keychain/);
  assert.throws(() => planIsolated(['../escape'], { platform: 'linux', userHome, env: {}, checkout }), /name/);
});

function chromeOnly(directory: string) {
  const chrome = join(directory, 'chrome');
  writeFileSync(chrome, '#!/bin/sh\n');
  chmodSync(chrome, 0o700);
  return { CHROME_PATH: chrome };
}

test('keeps isolated profiles under the state folder', async (t) => {
  const { planIsolated } = await load();
  const { userHome, checkout, directory } = installFolders(t);
  const env = chromeOnly(directory);
  const plan = planIsolated(['demo'], { platform: 'linux', userHome, env, checkout });
  assert.equal(plan.profile, join(userHome, '.browser-pact/isolated/demo/profile'));
  assert.equal(plan.state, join(userHome, '.browser-pact/isolated/demo/state'));
  const moved = planIsolated(['demo'], { platform: 'linux', userHome, env: { ...env, BROWSER_PACT_HOME: join(directory, 'state') }, checkout });
  assert.equal(moved.profile, join(directory, 'state/isolated/demo/profile'));
  // The printed command must work from any folder.
  const relative = planIsolated(['demo'], { platform: 'linux', userHome, env: { ...env, BROWSER_PACT_HOME: 'state' }, checkout });
  assert.equal(relative.state, resolve('state/isolated/demo/state'));
});

test('names a profile left in the earlier folder instead of starting an empty one', async (t) => {
  const { planIsolated } = await load();
  const { userHome, checkout, directory } = installFolders(t);
  const env = chromeOnly(directory);
  const context = { platform: 'linux', userHome, env, checkout };
  const earlier = join(userHome, '.browser-pact-isolated');
  mkdirSync(join(earlier, 'demo/profile'), { recursive: true });
  assert.throws(() => planIsolated(['demo'], context), (error: Error) => {
    assert.ok(error.message.includes(join(earlier, 'demo')), error.message);
    assert.ok(error.message.includes(`mv ${join(earlier, 'demo')} ${join(userHome, '.browser-pact/isolated/demo')}`), error.message);
    return true;
  });
  // Another name, a moved profile and a folder chosen by hand all start.
  planIsolated(['other'], context);
  assert.equal(planIsolated(['demo'], { ...context, env: { ...env, BROWSER_PACT_ISOLATED_HOME: earlier } }).profile, join(earlier, 'demo/profile'));
  mkdirSync(join(userHome, '.browser-pact/isolated/demo/profile'), { recursive: true });
  planIsolated(['demo'], context);
});

/**
 * A checkout to install from, and a stand-in for the browser. It answers on the debugging pipe and starts a helper
 * that ignores SIGTERM, as a Broker that hangs could. `behaviour` runs in the stand-in after both have started.
 */
function standIn(t: TestContext, behaviour: string) {
  // Registered first, so that it runs before the folder with the process IDs is removed.
  t.after(() => { for (const pid of running()) process.kill(pid, 'SIGKILL'); });
  const { userHome, checkout, directory } = installFolders(t);
  for (const folder of ['broker', 'mcp', 'dist/extension']) mkdirSync(join(checkout, folder), { recursive: true });
  writeFileSync(join(checkout, 'broker/broker.ts'), 'console.log("fixture Broker");');
  writeFileSync(join(checkout, 'mcp/server.ts'), 'console.log("fixture MCP");');
  writeFileSync(join(checkout, 'dist/extension/manifest.json'), '{"name":"browser-pact","version":"0.0.2","manifest_version":3}');
  const chrome = join(directory, 'chrome');
  const log = join(userHome, '.browser-pact/isolated/demo/state/logs/broker.stderr');
  const pids = join(directory, 'pids');
  writeFileSync(chrome, `#!${process.execPath}
const { spawn } = require('node:child_process');
const { appendFileSync, writeFileSync, writeSync } = require('node:fs');
const { Socket } = require('node:net');
const helper = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); process.stdout.write('on'); setInterval(() => {}, 1000)"],
  { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
const log = ${JSON.stringify(log)};
let close = () => process.exit(0);
helper.stdout.once('data', () => {
  writeFileSync(${JSON.stringify(pids)}, process.pid + ' ' + helper.pid);
  new Socket({ fd: 3 }).setEncoding('utf8').on('data', (text) => {
    for (const message of text.split('\\0').filter(Boolean)) {
      const { id, method } = JSON.parse(message);
      if (method === 'Browser.close') close();
      writeSync(4, JSON.stringify({ id }) + '\\0');
    }
  }).on('error', () => {});
  ${behaviour}
});
`);
  chmodSync(chrome, 0o700);
  const started = () => existsSync(pids) ? readFileSync(pids, 'utf8').split(' ').map(Number) : [];
  // One that has ended but is not reaped yet does not count.
  const running = () => started().filter((pid) => /^[^Z]/.test(spawnSync('/bin/ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim()));
  const context = { platform: 'linux', userHome, env: { PATH: process.env.PATH, CHROME_PATH: chrome }, checkout };
  return { context, log, started, running };
}

for (const [name, behaviour] of [
  ['closes when it is asked to', ''],
  ['hangs', "close = () => {}; process.on('SIGTERM', () => {});"],
]) {
  test(`gives up on a Broker that does not report, and leaves nothing of a browser that ${name}`, async (t) => {
    const { runIsolated } = await load();
    const { context, started, running } = standIn(t, behaviour);
    await assert.rejects(runIsolated(['demo'], { ...context, readyTimeoutMs: 1_500 }), /did not report the extension within 1\.5 seconds/);
    assert.equal(started().length, 2);
    assert.deepEqual(running(), []);
  });
}

test('says at once that the browser closed before it was ready', async (t) => {
  const { runIsolated } = await load();
  const { context, started, running } = standIn(t, 'setTimeout(() => process.exit(3), 1500);');
  await assert.rejects(runIsolated(['demo'], context), /browser closed before/);
  assert.equal(started().length, 2);
  assert.deepEqual(running(), []);
});

test('takes the report of this start, not one that an earlier start left in the log', async (t) => {
  const { runIsolated } = await load();
  const { context, log } = standIn(t, '');
  mkdirSync(resolve(log, '..'), { recursive: true });
  writeFileSync(log, 'Extension ready\n');
  await assert.rejects(runIsolated(['demo'], { ...context, readyTimeoutMs: 1_500 }), /did not report/);
  const ready = standIn(t, "appendFileSync(log, 'Extension ready\\n'); setTimeout(() => { helper.kill('SIGKILL'); process.exit(0); }, 1000);");
  assert.equal(await runIsolated(['demo'], ready.context), 0);
});
