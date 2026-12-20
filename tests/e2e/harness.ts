import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { copyFile, mkdir, mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { EXTENSION_ID, NATIVE_HOST_NAME, STATE_FOLDER_ENV } from '../../shared/identity.ts';
import { startTestSite } from '../../test-site/server.ts';
import type { SiteUrls } from '../../test-site/server.ts';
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
}

interface Harness {
  extensionId: string;
  directory: string;
  urls: SiteUrls;
  agents: readonly Client[];
  person: ReturnType<typeof createPerson>;
  pids: { chrome: number; broker: number; agents: number[] };
  callTool(agent: number, name: string, args?: Record<string, unknown>): Promise<unknown>;
}

async function makeEnvironment(directory: string) {
  const profile = join(directory, 'chrome-profile');
  const config = join(directory, 'config');
  const env = {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    DISPLAY: process.env.DISPLAY,
    XAUTHORITY: process.env.XAUTHORITY,
    WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY,
    XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
    HOME: join(directory, 'home'),
    TMPDIR: join(directory, 'tmp'),
    CHROME_CONFIG_HOME: config,
    XDG_CONFIG_HOME: config,
    XDG_CACHE_HOME: join(directory, 'cache'),
    XDG_DATA_HOME: join(directory, 'data'),
    XDG_STATE_HOME: join(directory, 'state'),
    [STATE_FOLDER_ENV]: join(directory, 'browser-pact-home'),
  };
  const hostDir = join(profile, 'NativeMessagingHosts');
  await Promise.all([env.HOME, env.TMPDIR, env[STATE_FOLDER_ENV], hostDir].map((path) => (
    mkdir(path, { recursive: true })
  )));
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

async function connectBroker(chrome: ChromePipe, directory: string, signal: AbortSignal) {
  // The empty service worker leaves this native connection to the harness.
  const panel = await chrome.open(`chrome-extension://${EXTENSION_ID}/panel.html`, signal);
  await panel.evaluate(`(() => {
    const port = chrome.runtime.connectNative(${JSON.stringify(NATIVE_HOST_NAME)});
    globalThis.brokerPort = port;
    port.onDisconnect.addListener(() => {
      globalThis.brokerError = chrome.runtime.lastError?.message ?? 'Broker disconnected';
    });
  })()`, signal);
  while (true) {
    const error = await panel.evaluate<string | undefined>('globalThis.brokerError', signal);
    if (error) throw new Error(error);
    const pid = await readBrokerPid(directory);
    if (pid && (await readFile(join(directory, 'broker.log'), 'utf8')).includes('Broker ready\n')) {
      if (!signalProcess(pid)) throw new Error('Broker exited during setup');
      return { pid, panel };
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
      `--user-data-dir=${profile}`, '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
      '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
      '--password-store=basic', '--use-mock-keychain', '--disable-breakpad',
      '--disable-dev-shm-usage', '--enable-logging=stderr', '--window-size=1280,900',
      ...(headless === '1' ? ['--headless'] : []),
      ...(ozonePlatform ? [`--ozone-platform=${ozonePlatform}`] : []),
      ...(settings.E2E_CHROME_NO_SANDBOX === '1' ? ['--no-sandbox'] : []),
      'about:blank',
    ];
    const chromeLog = await open(join(directory, 'chrome.log'), 'a');
    const startSignal = AbortSignal.timeout(startTimeout);
    try {
      const chromeEnv = ozonePlatform === 'wayland'
        ? { ...env, DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS }
        : env;
      chrome = new ChromePipe(chromeBinary, args, chromeEnv, directory, chromeLog.fd);
    } finally {
      await chromeLog.close();
    }

    let extensionId: string;
    let broker: Awaited<ReturnType<typeof connectBroker>>;
    try {
      await chrome.send('Browser.getVersion', {}, undefined, startSignal);
      ({ id: extensionId } = await chrome.send<{ id: string }>(
        'Extensions.loadUnpacked', { path: join(repo, 'dist/extension') }, undefined, startSignal,
      ));
      if (extensionId !== EXTENSION_ID) {
        throw new Error(`Chrome loaded extension ${extensionId}; expected ${EXTENSION_ID}`);
      }
      for (const path of options.fixtureExtensions ?? []) {
        await chrome.send('Extensions.loadUnpacked', { path }, undefined, startSignal);
      }
      broker = await connectBroker(chrome, directory, startSignal);
    } catch (error) {
      if (startSignal.aborted) {
        throw new Error(`Chrome setup timed out after ${startTimeout} ms`, { cause: error });
      }
      throw error;
    }

    const agentPids: number[] = [];
    for (let index = 0; index < agentCount; index++) {
      const agent = new Client({ name: 'browser-pact-e2e', version: '0.0.0' });
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [join(repo, 'mcp/server.ts')],
        cwd: directory,
        env: { HOME: env.HOME, TMPDIR: env.TMPDIR, [STATE_FOLDER_ENV]: env[STATE_FOLDER_ENV] },
        stderr: 'inherit',
      });
      clients.push(agent);
      await agent.connect(transport, { timeout: 10_000 });
      if (!transport.pid) throw new Error('Agent exited during setup');
      agentPids.push(transport.pid);
    }
    // An Agent may take time to initialize after the browser and broker start.
    await chrome.send('Browser.getVersion');
    if (!signalProcess(broker.pid)) throw new Error('Broker exited during setup');
    for (const pid of agentPids) {
      if (!signalProcess(pid)) throw new Error('Agent exited during setup');
    }

    setup = false;
    return await run({
      extensionId, directory, urls: site.urls, agents: clients, person: createPerson(chrome, broker.panel),
      pids: { chrome: chrome.pid, broker: broker.pid, agents: agentPids },
      async callTool(index, name, args = {}) {
        const agent = clients[index];
        if (!agent) throw new RangeError(`No Agent at index ${index}`);
        const reply = await agent.callTool({ name, arguments: args });
        if (!reply.isError && reply.structuredContent !== undefined) return reply.structuredContent;
        if (!Array.isArray(reply.content)) throw new Error(`${name} returned no tool content`);
        const text = reply.content.find((part) => part.type === 'text')?.text;
        if (typeof text !== 'string') throw new Error(`${name} returned no text result`);
        if (reply.isError && text === placeholderToolError) receivedPlaceholder = true;
        return reply.isError ? text : JSON.parse(text);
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
    const cleanup = await Promise.allSettled([
      ...clients.map((agent) => agent.close()),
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
