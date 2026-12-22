import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import type { Socket } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createCallLog } from '../../mcp/call-log.ts';
import { listen, temporaryHome } from './broker-wire.ts';

const serverPath = fileURLToPath(new URL('../../mcp/server.ts', import.meta.url));
const token = 'cd'.repeat(32);
const day = 24 * 60 * 60_000;

/** A Broker that answers every request with a list without Spaces. */
async function answeringBroker(state: ReturnType<typeof temporaryHome>) {
  mkdirSync(join(state.home, 'run'), { mode: 0o700 });
  writeFileSync(join(state.home, 'token'), token + '\n', { mode: 0o600 });
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    createInterface({ input: socket }).on('line', (line) => {
      const { t, id, agentKey } = JSON.parse(line);
      const reply = t === 'hello'
        ? { t: 'welcome', agentKey, extensionReady: true, browser: { key: 'unknown' }, version: '0.0.0' }
        : { t: 'res', id, ok: true, result: { you: 'a', name: 'page-secret', spaces: [] } };
      socket.write(JSON.stringify(reply) + '\n');
    });
  });
  await listen(server, join(state.home, 'run/broker.sock'));
  state.defer(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
}

async function mcpServer(t: TestContext, prepare: (home: string) => void = () => {}, agentName = 'Checkout agent') {
  const state = temporaryHome(t);
  await answeringBroker(state);
  prepare(state.home);
  const client = new Client({ name: 'call-log-test', version: '0.0.0' });
  const transport = new StdioClientTransport({
    command: process.execPath, args: [serverPath], stderr: 'ignore',
    env: { HOME: state.home, BROWSER_PACT_HOME: state.home, BROWSER_PACT_AGENT_NAME: agentName },
  });
  await client.connect(transport);
  state.defer(() => {
    process.kill(transport.pid!);
    return client.close();
  });
  const logs = join(state.home, 'logs');
  const path = join(logs, `mcp-${transport.pid}.log`);
  return {
    logs, path,
    call: (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args }),
    text: () => readFileSync(path, 'utf8'),
    lines: () => readFileSync(path, 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}

test('logs the time, Agent, tool, duration and outcome of every call, readable only by the user', async (t) => {
  const { call, lines, path, logs } = await mcpServer(t);
  const before = Date.now();
  assert.ok(!(await call('spaces_list')).isError);
  assert.equal((await call('browser_click', { tabId: 'not a number' })).isError, true);

  const [listed, refused, ...rest] = lines();
  assert.equal(rest.length, 0);
  for (const line of [listed, refused]) {
    assert.deepEqual(Object.keys(line), ['time', 'agent', 'tool', 'ms', 'outcome']);
    const time = Date.parse(String(line.time));
    assert.ok(time >= before && time <= Date.now(), String(line.time));
    assert.equal(line.agent, 'Checkout agent');
    assert.ok(typeof line.ms === 'number' && line.ms >= 0 && line.ms <= Date.now() - before + 1, String(line.ms));
  }
  assert.deepEqual([listed.tool, listed.outcome], ['spaces_list', 'ok']);
  assert.deepEqual([refused.tool, refused.outcome], ['browser_click', 'BAD_REQUEST']);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(statSync(logs).mode & 0o777, 0o700);
});

test('keeps arguments, results, the token and names of unknown tools out of the log, and cleans the Agent name', async (t) => {
  const { call, lines, text } = await mcpServer(t, undefined, 'Checkout\n"agent"');
  await call('browser_type', { tabId: 1, text: 'typed-secret' });
  await call('browser_run', { tabId: 1, script: 'throw new Error("script-secret")' });
  await call('invented-secret');
  assert.match(JSON.stringify(await call('spaces_list')), /page-secret/);
  assert.deepEqual(lines().map((line) => line.tool), ['browser_type', 'browser_run', 'unknown', 'spaces_list']);
  assert.ok(lines().every((line) => line.agent === 'Checkoutagent'));
  assert.doesNotMatch(text(), /secret/);
  assert.ok(!text().includes(token));
});

test('a log that cannot be written does not fail the call', async (t) => {
  const { call, logs } = await mcpServer(t, (home) => writeFileSync(join(home, 'logs'), 'in the way'));
  for (let count = 0; count < 2; count++) assert.ok(!(await call('spaces_list')).isError);
  assert.equal(readFileSync(logs, 'utf8'), 'in the way');
});

test('removes MCP logs unused for more than 7 days and nothing else', async (t) => {
  const names = ['mcp-1.log', 'mcp-2.log', 'broker.stderr', 'mcp-notes.log'];
  const { call, logs, path } = await mcpServer(t, (home) => {
    mkdirSync(join(home, 'logs'));
    for (const name of names) {
      const file = join(home, 'logs', name);
      writeFileSync(file, 'old\n');
      const used = new Date(Date.now() - (name === 'mcp-2.log' ? 6 : 8) * day);
      utimesSync(file, used, used);
    }
  });
  await call('spaces_list');
  assert.deepEqual(names.filter((name) => existsSync(join(logs, name))), names.slice(1));
  assert.ok(existsSync(path));
});

test('keeps logging, owner-only, when an old log cannot be removed or the file was readable by others', async (t) => {
  const { call, lines, path } = await mcpServer(t, (home) => {
    const stuck = join(home, 'logs/mcp-1.log');
    mkdirSync(stuck, { recursive: true });
    const used = new Date(Date.now() - 8 * day);
    utimesSync(stuck, used, used);
  });
  await call('spaces_list');
  chmodSync(path, 0o644);
  await call('spaces_list');
  assert.equal(lines().length, 2);
  assert.equal(statSync(path).mode & 0o777, 0o600);
});

test('logs only known outcome codes', (t) => {
  const { home } = temporaryHome(t);
  const logCall = createCallLog(home, 'agent');
  for (const code of ['TIMEOUT', 'SCRIPT_ERROR', 'STEP_LIMIT', 'ORDER_4711', undefined]) logCall('browser_run', 1, code);
  const text = readFileSync(join(home, 'logs', `mcp-${process.pid}.log`), 'utf8');
  assert.deepEqual(text.trimEnd().split('\n').map((line) => JSON.parse(line).outcome), ['TIMEOUT', 'SCRIPT_ERROR', 'STEP_LIMIT', 'ERROR', 'ok']);
});
