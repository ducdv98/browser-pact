import assert from 'node:assert/strict';
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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
