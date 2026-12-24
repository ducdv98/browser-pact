import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { randomBytes } from 'node:crypto';
import { copyFile, cp, mkdir, mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { EXTENSION_ID, NATIVE_HOST_NAME, STATE_FOLDER_ENV } from '../../shared/identity.ts';
import { PROTOCOL_VERSION } from '../../shared/protocol.ts';
import type { Operation, OperationArgs, Response } from '../../shared/protocol.ts';
import { startTestSite } from '../../test-site/server.ts';
import type { SiteUrls } from '../../test-site/server.ts';
import { jsonLines } from '../unit/broker-wire.ts';
import { ChromePipe } from './chrome-pipe.ts';
import { createPerson } from './person.ts';
import { isPlaceholderFailure, placeholderToolError } from './placeholder.ts';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const logFiles = ['chrome.log', 'broker.log'] as const;
const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";

export class HarnessError extends Error {
  override name = 'HarnessError';
}

interface Options {
  agents?: number;
  env?: NodeJS.ProcessEnv;
  fixtureExtensions?: readonly string[];
  chromeArgs?: readonly string[];
  workerSetup?: string;
}

interface Harness {
  extensionId: string;
  directory: string;
  urls: SiteUrls;
  agents: readonly Client[];
  /** How to start one more MCP server for this browser. */
  mcpServer: { command: string; args: string[]; env: Record<string, string> };
  person: ReturnType<typeof createPerson>;
  browser: ChromePipe;
  restartBrowser(): Promise<void>;
  reloadExtension(): Promise<void>;
  pids: { chrome: number; broker: number; agents: number[] };
  callToolReply(agent: number, name: string, args?: Record<string, unknown>): ReturnType<Client['callTool']>;
  callTool(agent: number, name: string, args?: Record<string, unknown>): Promise<unknown>;
  connectBroker(): Promise<{
    /** Waits 2 s for the reply, or `ms`. */
    request<Op extends Operation>(op: Op, args: OperationArgs[Op] & { cancelId?: string }, ms?: number): Promise<Response>;
  }>;
}

export async function makeEnvironment(directory: string) {
  const profile = join(directory, 'chrome-profile');
  const config = join(directory, 'config');
  const env = {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    DISPLAY: process.env.DISPLAY,
    XAUTHORITY: process.env.XAUTHORITY,
    WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY,
    XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
    HOME: join(directory, 'home'),
    // macOS finds Downloads and Application Support through this instead of HOME.
    ...(process.platform === 'darwin' ? { CFFIXED_USER_HOME: join(directory, 'home') } : {}),
    TMPDIR: join(directory, 'tmp'),
    CHROME_CONFIG_HOME: config,
    XDG_CONFIG_HOME: config,
    XDG_CACHE_HOME: join(directory, 'cache'),
    XDG_DATA_HOME: join(directory, 'data'),
    XDG_STATE_HOME: join(directory, 'state'),
    [STATE_FOLDER_ENV]: join(directory, 'browser-pact-home'),
  };
  // Brave ignores the profile and looks for native hosts in per-user folders.
  const brave = /brave/i.test(process.env.E2E_CHROME_BIN ?? '');
  const hostDir = !brave ? join(profile, 'NativeMessagingHosts')
    : process.platform === 'darwin' ? join(env.HOME, 'Library/Application Support/Google/Chrome/NativeMessagingHosts')
      : join(config, 'BraveSoftware/Brave-Browser/NativeMessagingHosts');
  await Promise.all([env.HOME, env.TMPDIR, env[STATE_FOLDER_ENV], hostDir].map((path) => (
    mkdir(path, { recursive: true })
  )));
  if (brave) {
    // Brave asks where to save each download, before it closes a window with several tabs, and before a link opens the
    // mail program; Chrome does not.
    await mkdir(join(profile, 'Default'), { recursive: true });
    await writeFile(join(profile, 'Default/Preferences'), JSON.stringify({
      download: { prompt_for_download: false }, brave: { enable_window_closing_confirm: false },
      protocol_handler: { allowed_origin_protocol_pairs: { [`http://127.0.0.1:${process.env.E2E_SITE_PORT ?? 8765}`]: { mailto: true } } },
    }));
  }
  return { profile, hostDir, env };
}

async function registerBroker(directory: string, hostDir: string, state: string) {
  const launcher = join(directory, 'launch-broker');
  const pidFile = join(directory, 'broker.pid');
  const log = join(directory, 'broker.log');
  await writeFile(launcher, [
    '#!/bin/sh',
    `export ${STATE_FOLDER_ENV}=${quote(state)}`,
    `printf '%s\\n' "$$" > ${quote(pidFile)}`,
    `exec ${quote(process.execPath)} ${quote(join(repo, 'broker/broker.ts'))} "$@" 2>> ${quote(log)}`,
    '',
  ].join('\n'), { mode: 0o700 });
  await writeFile(join(hostDir, `${NATIVE_HOST_NAME}.json`), JSON.stringify({
    name: NATIVE_HOST_NAME,
    description: 'browser-pact e2e broker',
    path: launcher,
    type: 'stdio',
    allowed_origins: [`chrome-extension://${EXTENSION_ID}/`],
  }));
}

async function readBrokerPid(directory: string) {
  const pid = Number(await readFile(join(directory, 'broker.pid'), 'utf8').catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return '';
  }));
  return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
}

function signalProcess(pid: number, signal: NodeJS.Signals | 0 = 0) {
  try {
    process.kill(pid, signal);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
    return false;
  }
}

async function stopBroker(directory: string) {
  const pid = await readBrokerPid(directory);
  if (!pid || !signalProcess(pid, 'SIGTERM')) return;
  for (let attempt = 0; attempt < 40; attempt++) {
    if (!signalProcess(pid)) return;
    if (attempt === 20) signalProcess(pid, 'SIGKILL');
    await delay(25);
  }
  throw new HarnessError(`Broker process ${pid} is still present after teardown`);
}

async function waitForBroker(directory: string, state: string, signal: AbortSignal) {
  while (true) {
    const pid = await readBrokerPid(directory);
    if (pid && (await readFile(join(directory, 'broker.log'), 'utf8')).includes('Broker ready\n')) {
      if (!signalProcess(pid)) throw new Error('Broker exited during setup');
      const token = await readFile(join(state, 'token'), 'utf8');
      const peer = jsonLines(createConnection({ path: join(state, 'run', 'broker.sock'), signal }));
      try {
        peer.send({
          t: 'hello', protocol: PROTOCOL_VERSION, token: token.trim(),
          agentKey: randomBytes(12).toString('base64url'), agentName: 'browser-pact-e2e-readiness',
        });
        const welcome = await peer.receive();
        if (welcome.t === 'welcome' && welcome.extensionReady) return pid;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && (error as NodeJS.ErrnoException).code !== 'ECONNREFUSED') throw error;
      } finally {
        peer.destroy();
      }
    }
    await delay(25, undefined, { signal });
  }
}

async function saveLogs(directory: string, logParent?: string) {
  const parent = logParent ? resolve(logParent) : tmpdir();
  await mkdir(parent, { recursive: true });
  const destination = await mkdtemp(join(parent, 'browser-pact-e2e-logs-'));
  await Promise.all(logFiles.map((file) => copyFile(join(directory, file), join(destination, file))));
  console.error(`E2E failure logs: ${destination}`);
}

export async function withHarness<T>(options: Options, run: (harness: Harness) => Promise<T>): Promise<T> {
  const settings = { ...process.env, ...options.env };
  let directory: string | undefined;
  let chrome: ChromePipe | undefined;
  let site: Awaited<ReturnType<typeof startTestSite>> | undefined;
  const clients: Client[] = [];
  const peers: ReturnType<typeof jsonLines>[] = [];
  let setup = true;
  let receivedPlaceholder = false;
  let failed = false;
  let failure: unknown;

  try {
    const startTimeout = Number(settings.E2E_CHROME_START_TIMEOUT_MS ?? 30_000);
    const agentCount = options.agents ?? 1;
    if (!Number.isInteger(startTimeout) || startTimeout < 1 || startTimeout > 2_147_483_647) {
      throw new Error('E2E_CHROME_START_TIMEOUT_MS must be a positive timeout in milliseconds');
    }
    if (!Number.isSafeInteger(agentCount) || agentCount < 1) {
      throw new Error('The harness needs at least one Agent');
    }

    // macOS can set TMPDIR to a path too long for the broker's Unix socket.
    const temporaryDirectory = await mkdtemp('/tmp/bp-e2e-');
    directory = temporaryDirectory;
    await Promise.all(logFiles.map((file) => writeFile(join(temporaryDirectory, file), '')));
    const { profile, hostDir, env } = await makeEnvironment(temporaryDirectory);
    await registerBroker(temporaryDirectory, hostDir, env[STATE_FOLDER_ENV]);
    site = await startTestSite(settings);
    const binary = settings.E2E_CHROME_BIN ?? (process.platform === 'darwin'
      ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
      : 'google-chrome');
    const chromeBinary = binary.includes('/') ? resolve(binary) : binary;
    const headless = settings.E2E_HEADLESS ?? (process.platform === 'linux' ? '1' : '0');
    const ozonePlatform = settings.E2E_OZONE_PLATFORM;
    const args = [
      // Brave on macOS downloads an update to itself in the background. Chrome ignores this switch.
      '--disable-brave-update',
      `--user-data-dir=${profile}`, '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', '--silent-debugger-extension-api',
      '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
      '--password-store=basic', '--use-mock-keychain', '--disable-breakpad',
      '--allow-pre-commit-input', '--disable-dev-shm-usage', '--enable-logging=stderr', '--window-size=1280,900',
      ...(headless === '1' ? ['--headless'] : []),
      ...(ozonePlatform ? [`--ozone-platform=${ozonePlatform}`] : []),
      ...(settings.E2E_CHROME_NO_SANDBOX === '1' ? ['--no-sandbox'] : []),
      ...(options.chromeArgs ?? []),
      'about:blank',
    ];
    let extensionPath = join(repo, 'dist/extension');
    if (options.workerSetup) {
      const copy = join(temporaryDirectory, 'extension');
      await cp(extensionPath, copy, { recursive: true });
      extensionPath = copy;
      const workerPath = join(copy, 'background.js');
      await copyFile(workerPath, join(copy, 'application-worker.js'));
      await writeFile(join(copy, 'test-worker-setup.js'), options.workerSetup);
      await writeFile(workerPath, "import './test-worker-setup.js';\nimport './application-worker.js';\n");
    }
    const panelUrl = `chrome-extension://${EXTENSION_ID}/panel.html`;
    async function startChrome(activeDirectory: string) {
      const chromeLog = await open(join(activeDirectory, 'chrome.log'), 'a');
      try {
        const chromeEnv = ozonePlatform === 'wayland'
          ? {
            ...env,
            DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
            // The Broker's focus guard must see the session, and change the settings mutter reads.
            XDG_SESSION_TYPE: process.env.XDG_SESSION_TYPE,
            XDG_CURRENT_DESKTOP: process.env.XDG_CURRENT_DESKTOP,
            GSETTINGS_BACKEND: process.env.GSETTINGS_BACKEND,
            XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
          }
          // The Broker tells the extension which kind of display it is.
          : ozonePlatform === 'x11' ? { ...env, XDG_SESSION_TYPE: 'x11' } : env;
        return new ChromePipe(chromeBinary, args, chromeEnv, activeDirectory, chromeLog.fd);
      } finally {
        await chromeLog.close();
      }
    }

    async function loadExtension(browser: ChromePipe, signal: AbortSignal) {
      await browser.send('Browser.getVersion', {}, undefined, signal);
      const { id } = await browser.send<{ id: string }>(
        'Extensions.loadUnpacked', { path: extensionPath }, undefined, signal,
      );
      if (id !== EXTENSION_ID) throw new Error(`Chrome loaded extension ${id}; expected ${EXTENSION_ID}`);
      for (const path of options.fixtureExtensions ?? []) {
        await browser.send('Extensions.loadUnpacked', { path }, undefined, signal);
      }
    }

    const startSignal = AbortSignal.timeout(startTimeout);
    let brokerPid: number;
    let panel: Awaited<ReturnType<ChromePipe['open']>>;
    try {
      chrome = await startChrome(temporaryDirectory);
      if (/brave/i.test(chromeBinary)) {
        // Brave reopens the last session by default. macOS ignores this protected setting in the profile
        // file, so change it as the Person would, on the settings page.
        const settingsPage = await chrome.open('chrome://settings/', startSignal);
        await settingsPage.evaluate("chrome.settingsPrivate.setPref('session.restore_on_startup', 5)", startSignal);
        await chrome.send('Target.closeTarget', { targetId: settingsPage.targetId }, undefined, startSignal);
      }
      await loadExtension(chrome, startSignal);
      brokerPid = await waitForBroker(directory, env[STATE_FOLDER_ENV], startSignal);
      panel = await chrome.open(panelUrl, startSignal);
    } catch (error) {
      if (startSignal.aborted) {
        throw new Error(`Chrome setup timed out after ${startTimeout} ms`, { cause: error });
      }
      throw error;
    }

    const mcpServer = {
      command: process.execPath,
      args: [join(repo, 'mcp/server.ts')],
      env: {
        HOME: env.HOME, TMPDIR: env.TMPDIR, [STATE_FOLDER_ENV]: env[STATE_FOLDER_ENV],
        BROWSER_PACT_CHROME_BIN: chromeBinary,
        ...(settings.E2E_CHROME_NO_SANDBOX === '1' ? { BROWSER_PACT_CHROME_NO_SANDBOX: '1' } : {}),
      },
    };
    const agentPids: number[] = [];
    for (let index = 0; index < agentCount; index++) {
      const agent = new Client({ name: 'browser-pact-e2e', version: '0.0.0' });
      const transport = new StdioClientTransport({ ...mcpServer, cwd: directory, stderr: 'inherit' });
      clients.push(agent);
      // On a busy machine a new process can take as long to start as the browser.
      await agent.connect(transport, { timeout: startTimeout });
      if (!transport.pid) throw new Error('Agent exited during setup');
      agentPids.push(transport.pid);
    }
    // An Agent may take time to initialize after the browser and broker start.
    await chrome.send('Browser.getVersion');
    if (!signalProcess(brokerPid)) throw new Error('Broker exited during setup');
    for (const pid of agentPids) {
      if (!signalProcess(pid)) throw new Error('Agent exited during setup');
    }

    setup = false;
    function sawPlaceholder(text: unknown) {
      if (text === placeholderToolError) receivedPlaceholder = true;
    }
    const callToolReply: Harness['callToolReply'] = async (index, name, args = {}) => {
      const agent = clients[index];
      if (!agent) throw new RangeError(`No Agent at index ${index}`);
      const reply = await agent.callTool({ name, arguments: args });
      if (reply.isError && Array.isArray(reply.content)) {
        sawPlaceholder(reply.content.find((part) => part.type === 'text')?.text);
      }
      return reply;
    };
    return await run({
      extensionId: EXTENSION_ID, directory, urls: site.urls, agents: clients, mcpServer,
      get person() { return createPerson(chrome!, panel); },
      get browser() { return chrome!; },
      async restartBrowser() {
        await chrome!.stop();
        await stopBroker(temporaryDirectory);
        await rm(join(temporaryDirectory, 'broker.pid'), { force: true });
        chrome = await startChrome(temporaryDirectory);
        const signal = AbortSignal.timeout(startTimeout);
        await loadExtension(chrome, signal);
        await waitForBroker(temporaryDirectory, env[STATE_FOLDER_ENV], signal);
        panel = await chrome.open(panelUrl, signal);
      },
      async reloadExtension() {
        const signal = AbortSignal.timeout(startTimeout);
        await loadExtension(chrome!, signal);
        panel = await chrome!.open(panelUrl, signal);
        await panel.evaluate('chrome.runtime.sendMessage({ type: "e2e-wake" }).catch(() => undefined)', signal);
      },
      pids: { chrome: chrome.pid, broker: brokerPid, agents: agentPids },
      callToolReply,
      async callTool(index, name, args = {}) {
        const reply = await callToolReply(index, name, args);
        if (!reply.isError && reply.structuredContent !== undefined) return reply.structuredContent;
        if (!Array.isArray(reply.content)) throw new Error(`${name} returned no tool content`);
        const text = reply.content.find((part) => part.type === 'text')?.text;
        if (typeof text !== 'string') throw new Error(`${name} returned no text result`);
        return reply.isError ? text : JSON.parse(text);
      },
      async connectBroker() {
        const state = env[STATE_FOLDER_ENV];
        const token = (await readFile(join(state, 'token'), 'utf8')).trim();
        const peer = jsonLines(createConnection(join(state, 'run', 'broker.sock')));
        peers.push(peer);
        peer.send({
          t: 'hello', protocol: PROTOCOL_VERSION, token,
          agentKey: randomBytes(12).toString('base64url'), agentName: 'browser-pact-wire-e2e',
        });
        const welcome = await peer.receive();
        if (welcome.t !== 'welcome' || welcome.extensionReady !== true) {
          throw new HarnessError('Broker did not welcome the test Agent with the extension connected');
        }
        let nextId = 0;
        const waiting = new Map<number, (reply: Response) => void>();
        return {
          async request(op, args, ms) {
            const id = ++nextId;
            const reply = Promise.withResolvers<Response>();
            waiting.set(id, reply.resolve);
            peer.send({ t: 'req', id, op, args });
            // Requests at the same time can be answered in any order.
            void peer.receive('res', ms).then((message) => {
              const next = message as Response;
              const deliver = waiting.get(next.id);
              if (!deliver) throw new HarnessError('Broker returned the wrong request id');
              waiting.delete(next.id);
              deliver(next);
            }).catch((error) => { waiting.delete(id); reply.reject(error); });
            const response = await reply.promise;
            if (!response.ok) sawPlaceholder(`${response.error.code}: ${response.error.message}`);
            return response;
          },
        };
      },
    });
  } catch (error) {
    failed = true;
    failure = setup ? new HarnessError(`E2E setup failed: ${String(error)}`, { cause: error }) : error;
    if (receivedPlaceholder && failure instanceof Error && isPlaceholderFailure(failure)) {
      Object.assign(failure, { placeholderReply: true });
    }
    throw failure;
  } finally {
    for (const peer of peers) peer.destroy();
    const cleanup = await Promise.allSettled([
      ...clients.map((agent) => agent.close()),
      ...peers.map((peer) => peer.closed),
      chrome?.stop(),
      site?.stop(),
    ]);
    const errors = cleanup.flatMap((item) => item.status === 'rejected' ? [item.reason] : []);
    if (directory) {
      try {
        await stopBroker(directory);
      } catch (error) {
        errors.push(error);
      }
      try {
        if (failed || errors.length > 0) await saveLogs(directory, settings.E2E_LOG_DIR);
      } catch (error) {
        errors.push(error);
      } finally {
        try {
          await rm(directory, { recursive: true, force: true, maxRetries: 3 });
        } catch (error) {
          errors.push(error);
        }
      }
    }
    if (errors.length > 0) {
      const cause = new AggregateError(failed ? [failure, ...errors] : errors);
      throw new HarnessError(failed ? `${String(failure)}; teardown also failed` : 'E2E teardown failed', { cause });
    }
  }
}
