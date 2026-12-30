import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { NATIVE_HOST_NAME } from '../../shared/identity.ts';
import { temporaryHome } from '../unit/broker-wire.ts';
import { until } from '../unit/firefox-fixture.ts';
import { firefoxPerson } from './person.ts';

const checkout = fileURLToPath(new URL('../../', import.meta.url));
const run = promisify(execFile);
const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";

function running(pid: number) {
  try { return process.kill(pid, 0); } catch { return false; }
}

test('a fresh home gets from install through sign-in to a first Agent task with the installed release', { timeout: 150_000 }, async (t) => {
  const executable = process.env.BROWSER_PACT_FIREFOX;
  assert.ok(executable, 'Set BROWSER_PACT_FIREFOX to the Firefox executable.');
  const state = temporaryHome(t);
  const userHome = join(state.home, 'person');
  const home = join(userHome, '.browser-pact');
  await mkdir(userHome);

  const visits: { webdriver: string; cookie: string }[] = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url!, 'http://localhost');
    if (url.pathname === '/seen') {
      visits.push({ webdriver: url.searchParams.get('webdriver')!, cookie: request.headers.cookie ?? '' });
      response.writeHead(204).end();
    } else {
      response.writeHead(200, {
        'Content-Type': 'text/html',
        ...(url.pathname === '/sign-in' ? { 'Set-Cookie': 'signed=in; Max-Age=3600; Path=/' } : {}),
      }).end(`<title>${url.pathname.slice(1)}</title><main>Page</main>
        <script>fetch('/seen?webdriver=' + navigator.webdriver)</script>`);
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  state.defer(() => new Promise<void>((done) => { server.close(() => done()); server.closeAllConnections(); }));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const url = (path: string) => `http://127.0.0.1:${address.port}${path}`;

  // Records the processes that this test starts, so that it ends those and no others.
  const pids = join(state.home, 'pids');
  const wrapped = join(state.home, 'firefox');
  await writeFile(pids, '');
  await writeFile(wrapped, `#!/bin/bash
[ "$1" = --version ] || echo "$$ $PPID" >> ${quote(pids)}
exec ${quote(executable)} "$@"
`, { mode: 0o700 });
  const started = () => readFileSync(pids, 'utf8').trim().split('\n').filter(Boolean)
    .map((line) => line.split(' ').map(Number) as [number, number]);

  const env: Record<string, string> = Object.fromEntries(['PATH', 'DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR', 'WAYLAND_DISPLAY',
    'DBUS_SESSION_BUS_ADDRESS'].flatMap((key) => process.env[key] === undefined ? [] : [[key, process.env[key]!]]));
  Object.assign(env, { HOME: userHome, XDG_SESSION_TYPE: process.env.XDG_SESSION_TYPE ?? 'x11' });
  const script = (name: string, args: string[], extra: Record<string, string> = {}) =>
    run(process.execPath, [join(checkout, 'scripts', name), ...args], { env: { ...env, ...extra }, timeout: 60_000 });

  await script('install.mjs', ['--browser', 'firefox', '--no-mcp-config'], { BROWSER_PACT_FIREFOX: wrapped });
  assert.ok(existsSync(join(userHome, '.mozilla/native-messaging-hosts', `${NATIVE_HOST_NAME}.json`)));
  // From here on nothing names Firefox but what the installer kept.
  const before = await script('doctor.mjs', ['--browser', 'firefox']);
  assert.match(before.stdout, /ok +Session holder: not running/);

  const client = new Client({ name: 'First', version: '1.0.0' });
  const transport = new StdioClientTransport({ command: process.execPath, args: [join(home, 'current/mcp/server.mjs')], env, stderr: 'pipe' });
  await client.connect(transport);
  state.defer(async () => {
    await client.close();
    const all = started().flatMap(([browser, parent]) => [browser, parent === process.pid ? 0 : parent]).filter(Boolean);
    for (const [browser] of started()) if (running(browser)) process.kill(browser, 'SIGTERM');
    await until(async () => all.every((pid) => !running(pid)) || undefined, 'Firefox and its holder to exit',
      AbortSignal.timeout(10_000)).catch((error) => {
      for (const pid of all) if (running(pid)) process.kill(pid, 'SIGKILL');
      throw error;
    });
  });
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 45_000 });
    return { isError: !!result.isError, text: (result.content as { text?: string }[])[0]?.text ?? '' };
  };

  await script('firefox-sign-in.mjs', [url('/sign-in')]);
  await until(async () => visits.length || undefined, 'the sign-in page', t.signal);
  assert.equal(visits[0].webdriver, 'false', 'The sign-in window is under remote control.');
  const refused = await call('spaces_create', { name: 'Task', url: url('/task') });
  assert.equal(refused.isError, true, refused.text);
  assert.match(refused.text, /^EXTENSION_NOT_CONNECTED: .*Ask the Person to close that window/);
  assert.equal(started().length, 1, 'A second Firefox was started on the profile.');

  const [[signIn]] = started();
  // The Person closes it with the button of the title bar, which Openbox draws above the right end of the window. A
  // signal would end Firefox before it had written the cookie down.
  const window = (await run('xprop', ['-root', '_NET_ACTIVE_WINDOW'], { env })).stdout.match(/0x[0-9a-f]+/)![0];
  const geometry = (await run('xwininfo', ['-id', window], { env })).stdout;
  const number = (label: string) => Number(new RegExp(`${label}: +(\\d+)`).exec(geometry)![1]);
  await firefoxPerson(t).click({ x: number('Absolute upper-left X') + number('Width') - 11, y: number('Absolute upper-left Y') - 10 });
  await until(async () => !running(signIn) || undefined, 'the sign-in window to close', t.signal);

  const created = await call('spaces_create', { name: 'Task', url: url('/task') });
  assert.equal(created.isError, false, created.text);
  await until(async () => visits.length > 1 || undefined, 'the task page', t.signal);
  assert.deepEqual(visits.at(-1), { webdriver: 'true', cookie: 'signed=in' });
  const snapshot = await call('browser_snapshot', { tabId: JSON.parse(created.text).tabId });
  assert.match(snapshot.text, /Page/);
  const after = await script('doctor.mjs', ['--browser', 'firefox']);
  assert.match(after.stdout, /ok +Session holder: running/);
  assert.match(after.stdout, /ok +Extension connected/);
  assert.equal(await readFile(join(home, 'settings.json'), 'utf8').then((text) => JSON.parse(text).firefoxPath), wrapped);
});
