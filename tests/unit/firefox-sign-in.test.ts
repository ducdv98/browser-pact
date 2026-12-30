import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { runSignIn } from '../../broker/firefox-sign-in.ts';
import { ensureFirefox } from '../../mcp/start-firefox.ts';
import { fakeFirefoxAt, fakeRun, firefoxFolders, holdProfile } from './firefox-install-fixtures.ts';

const linux = process.platform === 'linux' ? {} : { skip: 'Firefox is supported on Linux only.' };

async function fixture(t: TestContext) {
  const { home, userHome, directory } = firefoxFolders(t);
  const env: NodeJS.ProcessEnv = { DISPLAY: ':0', BROWSER_PACT_FIREFOX: await fakeFirefoxAt(directory) };
  const context = { platform: 'linux', userHome, env };
  const profile = join(home, 'firefox-profile');
  const run = (...args: string[]) => runSignIn(['--home', home, ...args], context);
  return { home, profile, context, directory, run };
}

test('sign-in opens the browser-pact profile without remote control', linux, async (t) => {
  const { profile, directory, run } = await fixture(t);
  mkdirSync(profile, { recursive: true });
  const result = await run('https://example.com/login');
  assert.equal(result.exitCode, 0, result.stderr);
  const { pid, args } = await fakeRun(directory);
  t.after(() => process.kill(pid, 'SIGKILL'));
  assert.deepEqual(args, ['--no-remote', '--profile', profile, 'https://example.com/login']);
  assert.match(result.stdout, /close/i);
  const again = await run();
  assert.equal(again.exitCode, 1);
  assert.match(again.stderr, /already open/);
});

test('sign-in needs an installation and takes only a web address', linux, async (t) => {
  const { profile, run } = await fixture(t);
  const missing = await run();
  assert.equal(missing.exitCode, 1);
  assert.match(missing.stderr, /install:host -- --browser firefox/);
  assert.equal(existsSync(profile), false);
  mkdirSync(profile, { recursive: true });
  for (const address of ['--remote-debugging-port', 'file:///etc/passwd', 'about:config']) {
    const result = await run(address);
    assert.equal(result.exitCode, 1, address);
  }
});

test('sign-in does not open a second window on a Firefox that Agents use', linux, async (t) => {
  const { profile, run } = await fixture(t);
  await holdProfile(t, profile, ['--profile', profile, '--remote-debugging-port', '0']);
  const result = await run();
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /Agents/);
});

test('an Agent that needs Firefox while the sign-in window is open is told to ask the Person to close it', linux, async (t) => {
  const { home, profile, context } = await fixture(t);
  await holdProfile(t, profile, ['--no-remote', '--profile', profile]);
  process.env.BROWSER_PACT_FIREFOX = context.env.BROWSER_PACT_FIREFOX;
  t.after(() => { delete process.env.BROWSER_PACT_FIREFOX; });
  await assert.rejects(ensureFirefox(home), /Ask the Person to close that window/);
});
