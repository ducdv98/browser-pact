import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { tools } from '../../mcp/tool-schemas.ts';
import { EXTENSION_ID, STATE_FOLDER_ENV } from '../../shared/identity.ts';
import { ChromePipe } from './chrome-pipe.ts';
import { HarnessError, withHarness } from './harness.ts';

const specification = await readFile(
  new URL('../../docs/Technical specification.md', import.meta.url), 'utf8',
);
const expectedInstructions = specification.match(/### Agent instructions\n[\s\S]*?```text\n([\s\S]*?)\n```/)?.[1];
assert.ok(expectedInstructions, 'The specification must contain the agent instructions');

test('a Person and two Agents use the isolated stack and it shuts down cleanly', async () => {
  const { pids, directory, urls } = await withHarness({ agents: 2 }, async (harness) => {
    assert.equal(harness.extensionId, EXTENSION_ID);
    assert.equal(harness.agents.length, 2);
    assert.equal(new Set(harness.pids.agents).size, 2);
    for (const agent of harness.agents) {
      assert.equal(agent.getServerVersion()?.name, 'browser-pact');
      assert.equal(agent.getInstructions(), expectedInstructions);
      const listed = (await agent.listTools()).tools;
      assert.equal(listed.length, 41);
      assert.deepEqual(listed.map(({ name }) => name).sort(), tools.map(({ name }) => name).sort());
      for (const { name, inputSchema } of tools) {
        const expected = z.toJSONSchema(inputSchema, { io: 'input', target: 'draft-7' });
        assert.deepEqual(listed.find((tool) => tool.name === name)?.inputSchema, expected, name);
      }
    }
    const run = await harness.agents[0].callTool({ name: 'browser_run', arguments: { tabId: 1, script: 'return 1;' } });
    assert.equal(run.isError, true);
    assert.deepEqual(run.content, [{ type: 'text', text: 'TAB_NOT_IN_SPACE: Tab 1 is not in a Space.' }]);

    const page = await harness.person.open(harness.urls.main);
    const button = 'document.querySelector("button")';
    const point = await page.evaluate<{ x: number; y: number }>(
      `(() => { const {x, y, width, height} = ${button}.getBoundingClientRect();
          return { x: x + width / 2, y: y + height / 2 }; })()`,
    );
    await page.click(point);
    assert.equal(await page.evaluate('document.querySelector("output").value'), 'trusted click');

    await page.evaluate(`(() => {
      const input = document.body.appendChild(document.createElement('input'));
      input.addEventListener('keydown', ({ isTrusted }) => input.dataset.trusted = isTrusted);
      input.focus();
      document.addEventListener('pointermove', ({ buttons, isTrusted }) => {
        if (buttons === 1) document.body.dataset.trustedDrag = isTrusted;
      });
    })()`);
    await page.keys({ key: 'a', code: 'KeyA', text: 'a', windowsVirtualKeyCode: 65 });
    assert.deepEqual(await page.evaluate('[document.querySelector("input").value, document.querySelector("input").dataset.trusted]'), ['a', 'true']);
    await page.drag(point, { x: 120, y: 100 });
    assert.equal(await page.evaluate('document.body.dataset.trustedDrag'), 'true');

    const urls = Object.values(harness.urls);
    for (const url of urls) assert.equal((await fetch(url)).status, 200, url);
    return { pids: harness.pids, directory: harness.directory, urls };
  });

  for (const pid of [pids.chrome, pids.broker, ...pids.agents]) {
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  }
  for (const url of urls) await assert.rejects(fetch(url));
  const directoryAccess = access(directory);
  let message: string | undefined;
  if (await directoryAccess.then(() => true, () => false)) {
    const paths = await readdir(directory, { recursive: true }).then(
      (paths) => paths.sort().join('\n') || '(empty)',
      (error) => `(listing failed with ${error.code})`,
    );
    message = `Harness directory still exists. Remaining paths follow.\n${paths}`;
  }
  await assert.rejects(directoryAccess, { code: 'ENOENT' }, message);
});

test('a taken test-site port reports a harness error and releases the earlier listeners', async () => {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const logs = await mkdtemp(join(tmpdir(), 'harness-smoke-logs-'));
    try {
      await assert.rejects(withHarness({ env: {
        E2E_FILES_PORT: String(address.port), E2E_LOG_DIR: logs,
      } }, async () => assert.fail('The stack must fail to start')), (error) => {
        assert.ok(error instanceof HarnessError);
        assert.match(error.message, /EADDRINUSE/);
        return true;
      });
      await assert.rejects(fetch(`http://127.0.0.1:${process.env.E2E_SITE_PORT ?? 8765}`));
    } finally {
      await rm(logs, { recursive: true, force: true });
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Chrome startup times out, stops the process and retains its logs', async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'harness-smoke-timeout-'));
  const previousTemp = process.env.TMPDIR;
  try {
    const longTemp = join(fixture, 'long-tmpdir-'.repeat(8));
    await mkdir(longTemp);
    process.env.TMPDIR = longTemp;
    const chrome = join(fixture, 'chrome');
    await writeFile(chrome, [
      '#!/bin/sh',
      'echo "Waiting for Chrome ($$)" >&2',
      `echo "Broker socket: $${STATE_FOLDER_ENV}/run/broker.sock" >&2`,
      'exec sleep 60',
    ].join('\n'), { mode: 0o700 });
    const logs = join(fixture, 'logs');
    await assert.rejects(withHarness({ env: {
      E2E_CHROME_BIN: chrome, E2E_CHROME_START_TIMEOUT_MS: '250', E2E_LOG_DIR: logs,
    } }, async () => assert.fail('The stack must fail to start')), (error) => {
      assert.ok(error instanceof HarnessError);
      assert.match(error.message, /Chrome setup timed out after 250 ms/);
      return true;
    });
    const [failure] = await readdir(logs);
    const output = await readFile(join(logs, failure, 'chrome.log'), 'utf8');
    const stalled = output.match(/^Waiting for Chrome \((\d+)\)$/m);
    assert.ok(stalled, output);
    assert.throws(() => process.kill(Number(stalled[1]), 0), { code: 'ESRCH' });
    const socket = output.match(/^Broker socket: (.+)$/m)?.[1];
    assert.ok(socket, output);
    assert.ok(Buffer.byteLength(socket) < 100, `Broker socket path exceeds the byte budget: ${socket}`);
    await access(join(logs, failure, 'broker.log'));
  } finally {
    if (previousTemp === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previousTemp;
    await rm(fixture, { recursive: true, force: true });
  }
});

for (const [description, args] of [
  ['another browser with a different profile', (directory: string) => [
    `--user-data-dir=${join(directory, 'tmp', 'bp-recording-export')}`, '--headless',
  ]],
  ['another browser with a space in its profile path', (directory: string) => [
    `--user-data-dir=${join(directory, 'profile Backup')}`, '--headless',
  ]],
  ['a process with a plain log path argument', (directory: string) => ['-f', join(directory, 'chrome.log')]],
  ['a process with a similarly named directory', (directory: string) => [`--database=${directory}-other/home`]],
] as const) test(`Chrome teardown leaves ${description} running`, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'harness-smoke-bystander-'));
  const bystander = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', '--', ...args(directory)], {
    detached: true, stdio: 'ignore',
  });
  const closed = new Promise<void>((resolve) => { bystander.once('close', () => resolve()); });
  try {
    await once(bystander, 'spawn');
    const pid = bystander.pid;
    assert.ok(pid);
    const browser = new ChromePipe(process.execPath, [
      '-e', '', '--', `--user-data-dir=${join(directory, 'profile')}`,
    ], process.env, directory, 2);
    await browser.stop();
    assert.doesNotThrow(() => process.kill(pid, 0), `${description} was killed during Chrome teardown`);
  } finally {
    bystander.kill('SIGKILL');
    await closed;
    await rm(directory, { recursive: true, force: true });
  }
});

for (const { detached, database, description } of [
  { detached: false, description: 'a helper in its process group' },
  { detached: true, description: 'a helper outside its process group' },
  { detached: true, database: '', description: 'a detached crash handler' },
  // macOS resolves /tmp to /private/tmp, and process.cwd() already answers with that.
  { detached: true, database: '/private', description: 'a detached crash handler with a resolved path' },
]) test(`Chrome teardown ends ${description} before removing the directory`, async (t) => {
  const fixture = await mkdtemp('/tmp/harness-smoke-');
  const chrome = join(fixture, 'chrome');
  const helperSocket = join(fixture, 'helper.sock');
  const directoryFile = join(fixture, 'directory');
  const server = createServer();
  // A helper that teardown missed ends with its socket, so a failure does not hang the run.
  server.on('connection', (socket) => t.after(() => socket.destroy()));
  const kill = process.kill.bind(process);
  let group: number | undefined;
  let held = false;
  try {
    const helperDone = once(server, 'connection').then(([socket]) => once(socket, 'end'));
    server.listen(helperSocket);
    await once(server, 'listening');
    await writeFile(chrome, [
      `#!${process.execPath}`,
      `const { fork } = require('node:child_process');`,
      `const { existsSync, mkdirSync, watch, writeFileSync } = require('node:fs');`,
      `const { createConnection } = require('node:net');`,
      `const directory = process.cwd();`,
      `if (process.argv[2] === 'helper') {`,
      `  const socket = createConnection(${JSON.stringify(helperSocket)});`,
      `  const watcher = watch(directory, () => {`,
      `    if (existsSync(directory)) return;`,
      `    mkdirSync(directory);`,
      `    watcher.close();`,
      `    socket.end();`,
      `  });`,
      `  socket.once('connect', () => process.send('ready'));`,
      `  socket.once('close', () => process.exit());`,
      `} else {`,
      `  writeFileSync(${JSON.stringify(directoryFile)}, directory);`,
      `  const helperOption = ${database !== undefined
        ? `'--database=${database}' + directory.replace(/^\\/private/, '') + '/home/Library/Application Support/Crashpad'`
        // Only its group identifies the helper that stays in it.
        : detached ? `process.argv.find((arg) => arg.startsWith('--user-data-dir='))` : `'--type=utility'`};`,
      `  fork(__filename, ['helper', helperOption, '--monitor-self'], { detached: ${detached}, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })`,
      `    .once('message', () => process.exit(0));`,
      `}`,
    ].join('\n'), { mode: 0o700 });

    // Hold the signal until teardown checks for survivors so the race is repeatable.
    t.mock.method(process, 'kill', (pid: number, signal?: NodeJS.Signals | number) => {
      if (!detached && pid < 0 && signal === 'SIGKILL' && group === undefined) {
        group = pid;
        held = true;
        return true;
      }
      if (group !== undefined && pid > 0 && signal === 'SIGKILL' && held) {
        held = false;
        kill(group, 'SIGKILL');
      }
      return kill(pid, signal);
    });
    await assert.rejects(withHarness({ env: {
      E2E_CHROME_BIN: chrome, E2E_LOG_DIR: join(fixture, 'logs'),
    } }, async () => assert.fail('The stack must fail to start')), {
      name: 'HarnessError', message: /Chrome (exited|closed the debugging pipe)/,
    });
    await Promise.race([
      helperDone,
      delay(5_000, undefined, { ref: false }).then(() => assert.fail('The Chrome helper did not exit')),
    ]);
    await assert.rejects(access(await readFile(directoryFile, 'utf8')), { code: 'ENOENT' });
  } finally {
    if (group !== undefined && held) {
      try {
        kill(group, 'SIGKILL');
      } catch (error) {
        const { code } = error as NodeJS.ErrnoException;
        if (code !== 'ESRCH' && !(code === 'EPERM' && process.platform === 'darwin')) throw error;
      }
    }
    server.close();
    const directory = await readFile(directoryFile, 'utf8').catch(() => undefined);
    if (directory) await rm(directory, { recursive: true, force: true });
    await rm(fixture, { recursive: true, force: true });
  }
});
