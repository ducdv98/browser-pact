import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { FIREFOX_EXTENSION_ID, NATIVE_HOST_NAME } from '../../shared/identity.ts';
import { temporaryHome, within } from '../unit/broker-wire.ts';
import { until } from '../unit/firefox-fixture.ts';

const mcp = fileURLToPath(new URL('../../mcp/server.ts', import.meta.url));
const broker = fileURLToPath(new URL('../../broker/broker.ts', import.meta.url));
const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
const run = promisify(execFile);

export async function firefoxHarness(t: TestContext, options: { brokenStart?: boolean; focusGuard?: boolean; traceCommands?: boolean; prefs?: string[];
  /** Runs the MCP server and the Broker that are installed in the state folder, or this Broker in their place. */
  installed?: { broker?: string };
} = {}) {
  const state = temporaryHome(t);
  const home = join(state.home, 'home');
  const holderPid = join(state.home, 'holder-pid');
  const brokerPid = join(state.home, 'broker-pid');
  const browserPid = join(state.home, 'browser-pid');
  const brokerLog = join(state.home, 'broker.log');
  const browserLog = join(state.home, 'browser.log');
  const launcher = join(home, 'broker');
  const manifests = join(home, '.mozilla/native-messaging-hosts');
  const profile = join(state.home, 'firefox-profile');
  const executable = process.env.BROWSER_PACT_FIREFOX;
  assert.ok(executable, 'Set BROWSER_PACT_FIREFOX to the Firefox executable.');

  const seen = new Map<string, number>();
  const focusEvents: string[] = [];
  const server = createServer((request, response) => {
    const url = request.url!;
    seen.set(url, (seen.get(url) ?? 0) + 1);
    if (url === '/redirect') response.writeHead(302, { Location: '/destination' }).end();
    else if (url === '/slow') setTimeout(() => response.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>slow</title>'), 1_000);
    else if (url.startsWith('/focus?')) {
      focusEvents.push(url.slice('/focus?'.length));
      response.writeHead(204).end();
    } else if (url === '/person' || url === '/space') {
      const name = url.slice(1);
      response.writeHead(200, { 'Content-Type': 'text/html' }).end(`<title>${name}</title><script>
        function report() { fetch('/focus?${name}=' + (document.hasFocus() ? 'focused' : 'blurred')); }
        addEventListener('focus', report);
        addEventListener('blur', report);
        report();
      </script>`);
    } else if (url !== '/pending') {
      response.writeHead(200, { 'Content-Type': 'text/html' }).end(
        `<title>${url.slice(1)}</title><main>Page</main>` +
        (url === '/destination' ? '<script>setTimeout(() => document.querySelector("main").id = "ready", 200)</script>' : '') +
        (url === '/commit' ? '<img src="/pending">' : ''));
    }
  });
  server.listen(0, '127.0.0.1');
  state.defer(() => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }));
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const url = (path: string) => `http://127.0.0.1:${address.port}${path}`;

  await mkdir(manifests, { recursive: true });
  await mkdir(profile);
  await writeFile(join(profile, 'user.js'), [
    'user_pref("browser.shell.checkDefaultBrowser", false);',
    `user_pref("browser.startup.homepage", ${JSON.stringify(url('/person-tab'))});`,
    ...(options.traceCommands ? ['user_pref("remote.log.level", "Debug");'] : []),
    ...options.prefs ?? [],
    '',
  ].join('\n'));
  await writeFile(launcher, `#!/bin/bash
echo "$$" > ${quote(brokerPid)}
exec ${quote(process.execPath)} ${quote(options.installed
  ? options.installed.broker ?? join(state.home, 'current/broker.mjs') : broker)} "$@" 2>>${quote(brokerLog)}
`, { mode: 0o700 });
  await writeFile(join(manifests, NATIVE_HOST_NAME + '.json'), JSON.stringify({
    name: NATIVE_HOST_NAME, description: 'browser-pact test Broker', path: launcher, type: 'stdio',
    allowed_extensions: [FIREFOX_EXTENSION_ID],
  }));
  const wrapped = join(home, 'firefox');
  await writeFile(wrapped, `#!/bin/bash
echo "$PPID" > ${quote(holderPid)}
echo "$$" > ${quote(browserPid)}
args=("$@")
args[-1]=${quote(url('/person'))}
exec ${quote(executable)} "${'${args[@]}'}"${options.traceCommands
    ? ` > >(tee -a ${quote(browserLog)}) 2> >(tee -a ${quote(browserLog)} >&2)` : ''}
`, { mode: 0o700 });
  await writeFile(join(state.home, 'settings.json'), JSON.stringify({
    browser: 'firefox', autoUpdate: false, gnomeFocusGuard: options.focusGuard,
  }));

  async function pidFrom(path: string) {
    const raw = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return '';
    });
    return Number(raw.trim()) || undefined;
  }

  function running(pid: number) {
    try {
      return process.kill(pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      return false;
    }
  }
  state.defer(async () => {
    const holder = await pidFrom(holderPid);
    const browser = await pidFrom(browserPid);
    const native = await pidFrom(brokerPid);
    if (holder && running(holder)) process.kill(holder, 'SIGTERM');
    try {
      await until(async () => [holder, browser, native].every((pid) => !pid || !running(pid)) || undefined,
        'our Firefox, holder and Broker to exit', AbortSignal.timeout(6_000));
    } catch (error) {
      if (browser && running(browser)) process.kill(-browser, 'SIGKILL');
      for (const pid of [holder, native]) if (pid && running(pid)) process.kill(pid, 'SIGKILL');
      throw error;
    }
  });

  const env = {
    ...Object.fromEntries(['DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR', 'WAYLAND_DISPLAY', 'XDG_CURRENT_DESKTOP',
      'GSETTINGS_BACKEND', 'DBUS_SESSION_BUS_ADDRESS'].flatMap((key) =>
      process.env[key] === undefined ? [] : [[key, process.env[key]]])),
    HOME: home,
    XDG_CONFIG_HOME: process.env.GSETTINGS_BACKEND === 'keyfile'
      ? process.env.XDG_CONFIG_HOME! : join(home, '.config'),
    XDG_CACHE_HOME: join(home, '.cache'),
    XDG_DATA_HOME: join(home, '.local/share'),
    XDG_SESSION_TYPE: process.env.XDG_SESSION_TYPE ?? 'x11',
    BROWSER_PACT_HOME: state.home,
    BROWSER_PACT_FIREFOX: options.brokenStart ? join(home, 'missing-firefox') : wrapped,
  };
  const lastFocus = (page: 'person' | 'space') => focusEvents.findLast((event) => event.startsWith(page + '='))?.split('=')[1];

  return {
    seen, url, lastFocus,
    /** The state folder, and the processes this harness started. */
    stateFolder: state.home,
    async processes() {
      return { holder: (await pidFrom(holderPid))!, browser: (await pidFrom(browserPid))!, broker: (await pidFrom(brokerPid))! };
    },
    async openPersonTab(waitForTab: () => Promise<unknown>) {
      const platform = process.env.XDG_SESSION_TYPE === 'wayland' ? 'wayland' : 'x11';
      const script = fileURLToPath(new URL(`../e2e/${platform}-keyboard.py`, import.meta.url));
      const keyboard = spawn('/usr/bin/python3', [script], { stdio: ['pipe', 'pipe', 'inherit'] });
      const closed = once(keyboard, 'close');
      try {
        const press = async (keys: string) => {
          const sent = once(keyboard.stdout, 'data', { signal: t.signal });
          keyboard.stdin.write(keys + '\n');
          assert.equal(String((await within(sent, 'desktop keypress', 5_000))[0]).trim(), 'pressed');
        };
        await press('29 20'); // Ctrl+T
        await waitForTab();
        await press('56 102'); // Alt+Home
      } finally {
        keyboard.stdin.end();
        try {
          await within(closed, 'desktop keyboard to exit');
        } finally {
          if (keyboard.exitCode === null && keyboard.signalCode === null) keyboard.kill('SIGTERM');
        }
      }
    },
    async commands() {
      const output = await readFile(browserLog, 'utf8');
      return [...output.matchAll(/WebDriverBiDiConnection \S+ -> \{\s*"id"\s*:\s*\d+,\s*"method"\s*:\s*"([^"]+)"/g)]
        .map(([, method]) => method);
    },
    async focusSetting() {
      const { stdout } = await run('gsettings', ['get', 'org.gnome.desktop.wm.preferences', 'focus-new-windows'],
        { env: { ...process.env, ...env } });
      return stdout.trim();
    },
    async agent(name: string) {
      const client = new Client({ name, version: '1.0.0' });
      const transport = new StdioClientTransport({
        command: process.execPath, args: [options.installed ? join(state.home, 'current/mcp/server.mjs') : mcp], stderr: 'pipe',
        env: { ...env, BROWSER_PACT_AGENT_NAME: name },
      });
      let diagnostics = '';
      transport.stderr?.on('data', (chunk) => { diagnostics += String(chunk); });
      await client.connect(transport);
      state.defer(() => client.close());
      return {
        tools: () => client.listTools(),
        async call(name: string, args: Record<string, unknown> = {}) {
          try {
            const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 45_000, signal: t.signal });
            const content = result.content as { type: string; text?: string; data?: string; mimeType?: string }[];
            return { isError: !!result.isError, text: content[0]?.text ?? '', content };
          } catch (error) {
            t.diagnostic(diagnostics + await readFile(brokerLog, 'utf8').catch(() => ''));
            throw error;
          }
        },
      };
    },
    async sawFocus() {
      return until(async () => lastFocus('person') === 'focused' || undefined, 'the Person’s page to gain focus', t.signal);
    },
    async settleFocus() {
      await delay(150, undefined, { signal: t.signal });
      return { person: lastFocus('person'), space: lastFocus('space') };
    },
  };
}
