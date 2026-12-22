import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { installFolders } from './g5-fixtures.ts';

const isolatedModule = '../../scripts/isolated-chrome.ts';
const load = async (): Promise<{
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
