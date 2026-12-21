import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { z } from 'zod';
import { tools } from '../../mcp/tool-schemas.ts';
import { EXTENSION_ID, STATE_FOLDER_ENV } from '../../shared/identity.ts';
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
  await assert.rejects(access(directory), { code: 'ENOENT' });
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
