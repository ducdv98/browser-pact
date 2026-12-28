import assert from 'node:assert/strict';
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { temporaryHome, within } from './broker-wire.ts';
import { browserRecords, fakeFirefox, firefoxSecret, holderEntry, launch, linux, startEntry, until } from './firefox-fixture.ts';

function ownBrowser(state: ReturnType<typeof temporaryHome>, signal: AbortSignal) {
  state.defer(async () => {
    for (const { pid } of await browserRecords(state.home)) {
      if (!pid) continue;
      try {
        const env = (await readFile(`/proc/${pid}/environ`, 'utf8')).split('\0');
        if (env.includes('BROWSER_PACT_HOME=' + state.home)) process.kill(pid, 'SIGTERM');
      } catch (error) {
        if (!['ENOENT', 'ESRCH'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      }
    }
    await until(async () => {
      try {
        await lstat(join(state.home, 'run/firefox-holder.sock'));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
        throw error;
      }
    }, 'detached holder to stop', signal);
  });
}

test('simultaneous MCP servers and a later caller share one holder and Firefox', linux, async (t) => {
  const state = temporaryHome(t);
  const executable = await fakeFirefox(state, 'configured-firefox');
  await writeFile(join(state.home, 'settings.json'), JSON.stringify({ firefoxPath: executable }));
  ownBrowser(state, t.signal);
  const env = { BROWSER_PACT_FIREFOX: undefined };
  const calls = Array.from({ length: 5 }, () => launch(state, startEntry, env));
  const completed = await within(Promise.all(calls.map(({ exited }) => exited)), 'concurrent startup', 8_000);
  for (const result of completed) {
    assert.deepEqual(result, { code: 0, signal: null, stdout: 'ready\n', stderr: '' });
  }
  assert.equal((await launch(state, startEntry, env).exited).code, 0);
  const records = await browserRecords(state.home);
  assert.equal(records.filter(({ pid }) => pid).length, 1);
  assert.equal(records.filter(({ method }) => method === 'session.new').length, 1);
});

test('MCP reports a refused session as a tool error after ending the Firefox it started', linux, async (t) => {
  const state = temporaryHome(t);
  ownBrowser(state, t.signal);
  const executable = await fakeFirefox(state);
  await writeFile(join(state.home, 'settings.json'), JSON.stringify({ firefoxPath: '/missing/firefox' }));
  const call = launch(state, startEntry, { BROWSER_PACT_FIREFOX: executable, TEST_FIREFOX_BEHAVIOR: 'refuse' });
  const result = await within(call.exited, 'startup failure', 8_000);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /^EXTENSION_NOT_CONNECTED: .*session not created.*A session is already started\./s);
  const [browser, session] = await browserRecords(state.home);
  assert.equal(session.method, 'session.new');
  assert.throws(() => process.kill(browser.pid, 0), { code: 'ESRCH' });
});

test('Firefox on PATH is found, and a profile already open in another Firefox is left alone', linux, async (t) => {
  const other = temporaryHome(t);
  const state = temporaryHome(t);
  ownBrowser(other, t.signal);
  const executable = await fakeFirefox(other);
  const env = { BROWSER_PACT_FIREFOX: undefined, PATH: other.home + ':' + process.env.PATH };
  assert.equal((await within(launch(other, startEntry, env).exited, 'first Firefox startup', 8_000)).code, 0);
  const [browser] = await browserRecords(other.home);
  const firstSecret = await firefoxSecret(browser.pid);

  await mkdir(join(state.home, 'firefox-profile'));
  const failed = await within(launch(state, startEntry, {
    ...env, BROWSER_PACT_FIREFOX: executable, TEST_FIREFOX_BEHAVIOR: 'profile-in-use',
  }).exited, 'profile in use', 8_000);
  assert.equal(failed.code, 1);
  assert.match(failed.stderr, /Close any Firefox window using the browser-pact profile/);
  assert.equal((await browserRecords(other.home)).length, 3);
  assert.equal(await firefoxSecret(browser.pid), firstSecret);
});

test('MCP startup keeps Firefox descendants from logging the secret with NODE_DEBUG', linux, async (t) => {
  const state = temporaryHome(t);
  ownBrowser(state, t.signal);
  const call = launch(state, startEntry, {
    BROWSER_PACT_FIREFOX: await fakeFirefox(state), NODE_DEBUG: 'CHILD*',
    TEST_FIREFOX_BEHAVIOR: 'debug-spawn',
  });
  const result = await within(call.exited, 'debug-enabled MCP startup', 8_000);
  assert.equal(result.code, 0);
  const [probe, browser] = await browserRecords(state.home);
  const secret = await firefoxSecret(browser.pid);
  assert.equal(result.stderr.includes(secret), false, 'MCP spawn diagnostics exposed the secret.');
  assert.equal(probe.descendantLoggedSecret, false, 'Descendant spawn diagnostics exposed the secret.');
});

test('MCP callers share one fast startup failure and a new call can retry', linux, async (t) => {
  const state = temporaryHome(t);
  ownBrowser(state, t.signal);
  const executable = await fakeFirefox(state);
  const attempts = join(state.home, 'attempts');
  const callers = join(state.home, 'callers');
  const release = join(state.home, 'release');
  const preload = join(state.home, 'fail-holder.mjs');
  const reason = 'Firefox startup failed before the holder could listen.';
  await writeFile(attempts, '');
  await writeFile(callers, '');
  await writeFile(preload, `
    import { appendFileSync, existsSync, writeSync } from 'node:fs';
    import { setTimeout as delay } from 'node:timers/promises';
    if (process.argv[1] === ${JSON.stringify(holderEntry)}) {
      appendFileSync(${JSON.stringify(attempts)}, 'attempt\\n');
      while (!existsSync(${JSON.stringify(release)})) await delay(5);
      writeSync(2, ${JSON.stringify(reason + '\n')});
      process.exit(1);
    }
  `);
  state.defer(() => writeFile(release, ''));
  const env = {
    BROWSER_PACT_FIREFOX: executable, NODE_OPTIONS: '--import=' + preload, TEST_FIREFOX_CALLERS: callers,
  };
  const first = launch(state, startEntry, env);
  await until(async () => (await readFile(attempts, 'utf8')) || undefined, 'first startup attempt', t.signal);
  const calls = [first, ...Array.from({ length: 5 }, () => launch(state, startEntry, env))];
  await until(async () => {
    if ((await readFile(callers, 'utf8')).split('\n').length === calls.length + 1) return true;
  }, 'concurrent startup callers', t.signal);
  await writeFile(release, '');

  const completed = await within(Promise.all(calls.map(({ exited }) => exited)), 'shared startup failure', 8_000);
  for (const result of completed) {
    assert.equal(result.code, 1);
    assert.equal(result.stderr, 'EXTENSION_NOT_CONNECTED: ' + reason + '\n');
  }
  assert.equal(await readFile(attempts, 'utf8'), 'attempt\n');

  assert.equal((await within(launch(state, startEntry, { BROWSER_PACT_FIREFOX: executable }).exited, 'new startup', 8_000)).code, 0);
  assert.equal((await browserRecords(state.home)).filter(({ pid }) => pid).length, 1);
});
