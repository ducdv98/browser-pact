import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, lstatSync, readdirSync, readFileSync, watch } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { EXTENSION_ID, NATIVE_HOST_NAME } from '../../shared/identity.ts';
import { VERSION } from '../../shared/version.ts';
import { withReleaseSession } from './claude-session.manual.ts';
import { waitFor } from './g1-tools.ts';
import { createPerson, dockOn } from './person.ts';

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

/** The home folder of a Person who uses Chrome, Claude Code and browser-pact, and a `claude` command that plays the real one. */
async function personalHome(t: TestContext) {
  const directory = await mkdtemp('/tmp/bp-person-');
  t.after(() => rm(directory, { recursive: true, force: true }));
  const home = join(directory, 'home');
  const registration = JSON.stringify({ name: NATIVE_HOST_NAME, path: join(home, '.browser-pact/bin/browser-pact-broker') });
  const files = {
    '.claude/settings.json': '{"theme":"dark"}', '.claude/.credentials.json': '{"kept":true}', '.claude/history.jsonl': '{}\n',
    '.claude.json': '{"mcpServers":{"browser-pact":{"command":"mine"}}}',
    '.browser-pact/token': 'token', '.browser-pact/settings.json': '{}', '.browser-pact/versions/0.0.1/manifest.json': '{}',
    '.browser-pact/logs/broker.stderr': 'Broker ready\n',
    '.config/google-chrome/Default/Preferences': '{}', '.config/google-chrome/Default/Cookies': 'cookies',
    [`.config/google-chrome/NativeMessagingHosts/${NATIVE_HOST_NAME}.json`]: registration,
    'Library/Application Support/Google/Chrome/Default/Preferences': '{}',
    [`Library/Application Support/Google/Chrome/NativeMessagingHosts/${NATIVE_HOST_NAME}.json`]: registration,
  };
  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(home, name)), { recursive: true });
    await writeFile(join(home, name), content);
  }
  const bin = join(directory, 'bin');
  await mkdir(bin);
  await writeFile(join(bin, 'claude'), `#!/bin/sh\nexec '${process.execPath}' '${path('fake-claude-session.ts')}' "$@"\n`, { mode: 0o755 });
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}` };
  for (const name of ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME', 'CLAUDE_CONFIG_DIR', 'BROWSER_PACT_HOME']) delete env[name];
  return {
    directory, env,
    /** Every file and folder with its content and times. */
    snapshot() {
      const names = readdirSync(home, { recursive: true, encoding: 'utf8' }).sort();
      for (const name of Object.keys(files)) assert.ok(names.includes(name), name);
      return names.map((name) => {
        const info = lstatSync(join(home, name));
        const content = info.isFile() ? createHash('sha256').update(readFileSync(join(home, name))).digest('hex') : '';
        return [name, info.mode, info.mtimeMs, info.ino, content].join(' ');
      });
    },
  };
}

/** What a process prints, and a way to wait for it. */
function follow(child: ChildProcess) {
  let shown = '';
  for (const stream of [child.stdout!, child.stderr!]) stream.setEncoding('utf8').on('data', (text: string) => { shown += text; });
  return {
    get shown() { return shown; },
    async until(pattern: RegExp, from = 0) {
      const deadline = performance.now() + 60_000;
      for (;;) {
        const match = pattern.exec(shown.slice(from));
        if (match) return match;
        assert.ok(performance.now() < deadline && child.exitCode === null && child.signalCode === null, `Expected ${pattern} in:\n${shown}`);
        await delay(50);
      }
    },
  };
}

/** Waits for the end of something. What hangs fails its test: a wait without a limit would keep the whole file running. */
async function ended(end: Promise<unknown>, name: string, output: { shown: string }) {
  const limit = new AbortController();
  try {
    await Promise.race([end, delay(40_000, undefined, { signal: limit.signal }).then(() => assert.fail(`${name} did not end. It showed:\n${output.shown}`))]);
  } finally {
    limit.abort();
  }
}

async function processesOf(directory: string) {
  const child = spawn('ps', ['-A', '-ww', '-o', 'pid=,stat=,command='], { stdio: ['ignore', 'pipe', 'ignore'] });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (text: string) => { output += text; });
  await once(child, 'close');
  return output.split('\n').filter((line) => line.includes(directory) && !/^\s*\d+\s+Z/.test(line));
}

test('Claude Code works through the installed release, stops at Take over and goes on after Give back', { timeout: 120_000 }, async (t) => {
  const { env, snapshot } = await personalHome(t);
  const before = snapshot();
  let folder = '';
  await withReleaseSession(async ({ directory, browser, shopUrl, startCommand }) => {
    folder = directory;
    const claude = spawn(startCommand, { env, stdio: 'pipe' });
    const output = follow(claude);
    const [, server] = await output.until(/connected \["(.+)"\]/);
    assert.equal(server, join(directory, 'browser-pact-home/current/mcp/server.mjs'), 'The release should serve, not the checkout');

    claude.stdin.write(`Open the shop at ${shopUrl}\n`);
    await output.until(/finished/);
    const person = createPerson(browser, await browser.open(`chrome-extension://${EXTENSION_ID}/panel.html`));
    const tabs = await person.extension.evaluate<chrome.tabs.Tab[]>('chrome.tabs.query({})');
    const tab = tabs.find(({ url }) => url?.startsWith(shopUrl));
    assert.ok(tab?.id);
    const page = await person.connectTab(tab.id);
    const badge = () => page.evaluate<string>('document.querySelector(\'[data-testid="cart-badge"]\')?.textContent');
    assert.equal(await badge(), '1');

    const from = output.shown.length;
    claude.stdin.write('Go on\n');
    await output.until(/working/, from);
    await dockOn(page).click('Take over');
    await output.until(/stopped .*USER_IN_CONTROL/, from);
    await dockOn(page).click('Give back');
    await output.until(/finished/, from);
    await waitFor(badge, (count) => count === '2', 'The Agent should go on after Give back');

    // It is still open when the script ends, as a forgotten session would be.
    assert.equal(claude.exitCode, null);
  });
  assert.deepEqual(snapshot(), before);
  assert.equal(existsSync(folder), false, 'The login of the session is in this folder');
  assert.deepEqual(await processesOf(folder), []);
});

test('the start command uses the login of the session, and no Console login', { timeout: 60_000 }, async () => {
  await withReleaseSession(async ({ directory, startCommand }) => {
    assert.deepEqual(JSON.parse(readFileSync(join(directory, 'claude/settings.json'), 'utf8')), { forceLoginMethod: 'claudeai' });
    assert.match(readFileSync(startCommand, 'utf8'), /^unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN$/m);
  });
});

const driver = `
  import { createInterface } from 'node:readline';
  import { runManualScript } from ${JSON.stringify(path('manual-script.ts'))};
  import script from ${JSON.stringify(path('claude-session.manual.ts'))};
  const answers = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
  const verdict = await runManualScript(script, 'claude-session', {
    directory: process.argv[2],
    ask: async (question) => { console.log(question); return (await answers.next()).value; },
  });
  console.log('verdict ' + verdict);
  process.exit();
`;

test('a signal while the release is built leaves no temporary files', { timeout: 120_000 }, async (t) => {
  const { directory, env, snapshot } = await personalHome(t);
  const before = snapshot();
  const temporary = join(directory, 'tmp');
  await mkdir(temporary);
  const driverFile = join(directory, 'driver.mjs');
  await writeFile(driverFile, driver);
  // The files are there for a tenth of a second only, so the test must not look for them now and then.
  const watcher = watch(temporary);
  t.after(() => watcher.close());
  const building = once(watcher, 'change');
  const script = spawn(process.execPath, [driverFile, join(directory, 'evidence')], { env: { ...env, TMPDIR: temporary }, stdio: 'pipe' });
  const closed = once(script, 'close');
  t.after(() => script.kill('SIGKILL'));
  const output = follow(script);
  await ended(building, 'The wait for the first temporary file', output);
  script.kill('SIGTERM');
  await ended(closed, 'The script', output);
  assert.deepEqual(readdirSync(temporary), []);
  assert.doesNotMatch(output.shown, /start-claude/);
  assert.deepEqual(snapshot(), before);
});

for (const ending of ['answers', 'quit', 'SIGINT', 'SIGTERM', 'SIGHUP', 'SIGKILL'] as const) {
  test(`the Person's own files are the same after the script ends by ${ending}`, { timeout: 120_000 }, async (t) => {
    const { directory, env, snapshot } = await personalHome(t);
    const before = snapshot();
    const evidence = join(directory, 'evidence');
    const driverFile = join(directory, 'driver.mjs');
    await writeFile(driverFile, driver);
    const script = spawn(process.execPath, [driverFile, evidence], { env, stdio: 'pipe' });
    const closed = once(script, 'close');
    const output = follow(script);
    let folder = '';
    let claude: ChildProcess | undefined;
    try {
      const command = (await output.until(/^ {2}(\/tmp\/\S+\/start-claude)$/m))[1];
      folder = dirname(command);
      assert.match(output.shown.slice(0, output.shown.indexOf(command)), /uses your Claude login and may cost money/);
      claude = spawn(command, { env, stdio: 'pipe' });
      const session = follow(claude);
      const claudeEnded = once(claude, 'exit');
      await session.until(/connected/);
      await output.until(/\[y\]es/);

      if (ending === 'answers') script.stdin.write('y\ny\ny\n');
      else if (ending === 'quit') script.stdin.write('y\nq\n');
      else script.kill(ending);
      await ended(closed, 'The script', output);
      if (ending === 'SIGKILL') {
        // Nothing can end the session then, except the Person. Chrome and the Broker end by themselves.
        claude.kill();
        await waitFor(() => processesOf(folder), (left) => left.length === 0, 'Chrome and the Broker should end');
      }
      await ended(claudeEnded, 'The session', session);

      assert.deepEqual(snapshot(), before, output.shown);
      assert.deepEqual(await processesOf(folder), [], output.shown);
      assert.equal(existsSync(folder), ending === 'SIGKILL');
      const written = await readdir(evidence).catch(() => []);
      assert.deepEqual(written, ending === 'answers' ? ['manual-claude-session.json'] : [], output.shown);
      if (ending === 'answers') {
        const { verdict, measurements, browserVersion } = JSON.parse(readFileSync(join(evidence, written[0]), 'utf8'));
        assert.deepEqual([verdict, measurements], ['pass', { Task: 'pass', 'Take over': 'pass', 'Give back': 'pass' }]);
        assert.match(browserVersion, /^Chrome\/\d+/);
        assert.ok(output.shown.includes(`browser-pact ${VERSION} runs`));
      }
    } finally {
      script.kill('SIGKILL');
      claude?.kill('SIGKILL');
      if (folder) await rm(folder, { recursive: true, force: true, maxRetries: 5 });
    }
  });
}
