import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFile, spawn } from 'node:child_process';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { SpaceSummary } from '../../shared/protocol.ts';
import { STATE_FOLDER_ENV } from '../../shared/identity.ts';
import { toolResult, waitFor } from './g1-tools.ts';
import { openPage } from './g2-tools.ts';
import { withHarness } from './harness.ts';

const launcher = fileURLToPath(new URL('../../scripts/isolated-chrome.mjs', import.meta.url));

test('a browser with an isolated profile shares no site data, Spaces or token with the everyday browser', { timeout: 90_000 }, async (t) => {
  await withHarness({}, async (harness) => {
    const url = `${harness.urls.main}/input-next.html`;
    const everydayState = harness.mcpServer.env[STATE_FOLDER_ENV];
    const everyday = await openPage(harness, 'Everyday Space', url);
    const readData = "[document.cookie, localStorage.getItem('fixture')]";
    const writeData = (value: string) => `document.cookie = 'fixture=${value}; max-age=600', localStorage.setItem('fixture', '${value}')`;
    await everyday.page.evaluate(writeData('everyday'));
    const listed = async () => toolResult<{ spaces: SpaceSummary[] }>(await harness.callTool(0, 'spaces_list')).spaces.map(({ name }) => name);

    const executable = harness.mcpServer.env.BROWSER_PACT_CHROME_BIN;
    const brave = /brave/i.test(executable);
    const child = spawn(process.execPath, [launcher, 'demo', '--headless', ...brave ? ['--browser', 'brave'] : []], {
      cwd: harness.directory, stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: process.env.PATH, HOME: harness.mcpServer.env.HOME, TMPDIR: harness.mcpServer.env.TMPDIR,
        [STATE_FOLDER_ENV]: everydayState, [brave ? 'BRAVE_PATH' : 'CHROME_PATH']: executable,
        E2E_CHROME_NO_SANDBOX: process.env.E2E_CHROME_NO_SANDBOX,
      },
    });
    const closed = once(child, 'close').then(() => true);
    let ended = false;
    let output = '';
    const agent = new Client({ name: 'browser-pact-e2e-isolated', version: '0.0.0' });
    try {
      const running = new Promise<boolean>((resolve) => {
        for (const stream of [child.stdout, child.stderr]) {
          stream.setEncoding('utf8').on('data', (text: string) => {
            output += text;
            if (output.includes('Press Ctrl-C to close it.')) resolve(true);
          });
        }
        void closed.then(() => resolve(false));
        // The launcher itself gives up after 30 seconds, but its browser can keep it open.
        void delay(45_000, false, { ref: false }).then(resolve);
      });
      if (!await running) {
        // Another profile would take Brave's cookies out of the Keychain, so there is nothing to share.
        assert.ok(brave && process.platform === 'darwin', output);
        assert.match(output, /Refused: Isolated Brave is not supported on macOS/);
        t.skip('Isolated Brave is not supported on macOS');
        return;
      }

      // The state folder as the printed command gives it to an Agent.
      const state = output.match(new RegExp(` env ${STATE_FOLDER_ENV}=(\\S+) `))?.[1].replaceAll("'", '');
      assert.ok(state, output);
      const token = (folder: string) => readFile(join(folder, 'token'), 'utf8');
      assert.ok(await token(state) !== await token(everydayState), 'The isolated browser should have its own token');
      const { command, args, env } = harness.mcpServer;
      await agent.connect(new StdioClientTransport({
        command, args, env: { ...env, [STATE_FOLDER_ENV]: state }, cwd: harness.directory, stderr: 'inherit',
      }));
      const call = async (name: string, input: Record<string, unknown> = {}) => {
        const reply = await agent.callTool({ name, arguments: input });
        assert.ok(Array.isArray(reply.content) && !reply.isError, JSON.stringify(reply.content));
        return JSON.parse(reply.content[0].text);
      };
      assert.deepEqual((await call('spaces_list')).spaces, [], 'The isolated browser should start without Spaces');
      const { tabId } = await call('spaces_create', { name: 'Isolated Space', url });
      await call('browser_wait', { tabId, load: true });
      const evaluate = (expression: string) => call('browser_evaluate', { tabId, expression });
      assert.equal(await evaluate('location.href'), url);
      assert.deepEqual(await evaluate(readData), ['', null], 'The isolated browser should not have the data of the everyday one');
      await evaluate(writeData('isolated'));
      assert.deepEqual(await evaluate(readData), ['fixture=isolated', 'isolated']);

      assert.deepEqual(await everyday.page.evaluate(readData), ['fixture=everyday', 'everyday']);
      assert.deepEqual((await call('spaces_list')).spaces.map(({ name }: SpaceSummary) => name), ['Isolated Space']);
      assert.deepEqual(await listed(), ['Everyday Space']);
    } finally {
      child.kill('SIGTERM');
      ended = await Promise.race([closed, delay(10_000, false, { ref: false })]);
      if (!ended) child.kill('SIGKILL');
      await agent.close();
    }
    assert.ok(ended, 'The launcher should end when it is asked to');
    assert.deepEqual(await listed(), ['Everyday Space'], 'The everyday browser should go on after the isolated one closes');
  });
});

test('the launcher ends itself and its browser when the Broker does not report', { timeout: 90_000 }, async (t) => {
  await withHarness({}, async (harness) => {
    const executable = harness.mcpServer.env.BROWSER_PACT_CHROME_BIN;
    const brave = /brave/i.test(executable);
    if (brave && process.platform === 'darwin') {
      t.skip('Isolated Brave is not supported on macOS');
      return;
    }
    const isolated = join(harness.directory, 'isolated');
    const temporary = join(harness.directory, 'isolated-tmp');
    // The Broker's start script cannot write its log here, so the Broker never starts.
    await mkdir(join(isolated, 'demo/state/logs/broker.stderr'), { recursive: true });
    await mkdir(temporary);
    const child = spawn(process.execPath, [launcher, 'demo', '--headless', ...brave ? ['--browser', 'brave'] : []], {
      cwd: harness.directory, stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: process.env.PATH, HOME: harness.mcpServer.env.HOME, TMPDIR: temporary, BROWSER_PACT_ISOLATED_HOME: isolated,
        [brave ? 'BRAVE_PATH' : 'CHROME_PATH']: executable, E2E_CHROME_NO_SANDBOX: process.env.E2E_CHROME_NO_SANDBOX,
      },
    });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (text: string) => { output += text; });
    const running = async () => (await promisify(execFile)('/bin/ps', ['-A', '-ww', '-o', 'pid=,command='], { maxBuffer: 16 * 1024 * 1024 }))
      .stdout.split('\n').filter((line) => line.includes(isolated));
    try {
      const closed = once(child, 'close');
      await waitFor(running, (lines) => lines.length > 1, 'The isolated browser should start');
      const [code] = await Promise.race([closed, delay(60_000, ['still open'], { ref: false })]);
      assert.match(output, /Refused: The Broker did not report the extension within 30 seconds/);
      assert.equal(code, 1, output);
      assert.deepEqual(await running(), []);
      assert.deepEqual(await readdir(temporary), []);
    } finally {
      child.kill('SIGKILL');
      for (const line of await running()) process.kill(Number.parseInt(line, 10), 'SIGKILL');
    }
  });
});
