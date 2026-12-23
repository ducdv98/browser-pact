import { execFile, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs, promisify } from 'node:util';
import { BROWSER_KEYS, browserLabel, findBrowser } from '../broker/browsers.ts';
import type { BrowserKey } from '../broker/browsers.ts';
import { runInstall, shellQuote } from '../broker/install.ts';
import { MCP_SERVER_NAME, STATE_FOLDER_ENV, resolveStateFolder } from '../shared/identity.ts';

export interface IsolatedContext {
  platform: string;
  userHome: string;
  env: NodeJS.ProcessEnv;
  checkout: string;
  /** How long the browser and its Broker may take to start. */
  readyTimeoutMs?: number;
}

export class IsolatedRefusal extends Error {}

interface Plan {
  name: string;
  browser: BrowserKey;
  executable: string;
  profile: string;
  state: string;
  hostDir: string;
  url?: string;
  headless: boolean;
  /** Brave looks for its native host in per-user folders; they live inside the profile. */
  env: NodeJS.ProcessEnv;
}

// Neither the updater nor the uninstaller removes `isolated` from the state folder.
function profileFolder(name: string, context: IsolatedContext) {
  const chosen = context.env.BROWSER_PACT_ISOLATED_HOME;
  if (chosen !== undefined) return resolve(chosen, name);
  const folder = resolve(resolveStateFolder(context.userHome, context.env), 'isolated', name);
  const earlier = join(context.userHome, '.browser-pact-isolated', name);
  if (existsSync(earlier) && !existsSync(folder)) {
    throw new IsolatedRefusal([
      `The profile "${name}" is still in the folder that earlier builds used. Close its browser, then move it:`,
      `  mkdir -p ${shellQuote(dirname(folder))} && mv ${shellQuote(earlier)} ${shellQuote(folder)}`,
      `If an Agent is connected to it, remove that connection (claude mcp remove ${MCP_SERVER_NAME}-${name}) and add it again with the command printed at the next start.`,
    ].join('\n'));
  }
  return folder;
}

export function planIsolated(argv: string[], context: IsolatedContext): Plan {
  const { values, positionals } = parseArgs({
    args: argv,
    options: { browser: { type: 'string' }, headless: { type: 'boolean' }, url: { type: 'string' } },
    allowPositionals: true,
    strict: true,
  });
  const name = positionals[0];
  if (!name || !/^[\w-]{1,40}$/.test(name)) throw new IsolatedRefusal('Give a name of letters, digits, - or _ (for example: node scripts/isolated-chrome.mjs demo).');
  const browser = (values.browser ?? 'chrome') as BrowserKey;
  if (!BROWSER_KEYS.includes(browser)) throw new IsolatedRefusal(`--browser must be one of ${BROWSER_KEYS.join(', ')}.`);
  if (browser === 'brave' && context.platform === 'darwin') {
    throw new IsolatedRefusal('Isolated Brave is not supported on macOS: a separate profile would move cookies and passwords out of the Keychain. Use Chrome or Chromium.');
  }
  const executable = findBrowser(browser, context.platform, context.env);
  if (!executable) throw new IsolatedRefusal(`${browserLabel[browser]} was not found. Install it or set its path variable.`);
  const base = profileFolder(name, context);
  const profile = join(base, 'profile');
  const config = join(profile, 'xdg-config');
  const linuxBrave = browser === 'brave' && context.platform === 'linux';
  return {
    name, browser, executable, profile, state: join(base, 'state'), url: values.url, headless: values.headless === true,
    hostDir: linuxBrave ? join(config, 'BraveSoftware/Brave-Browser/NativeMessagingHosts') : join(profile, 'NativeMessagingHosts'),
    env: linuxBrave
      ? { XDG_CONFIG_HOME: config, XDG_CACHE_HOME: join(profile, 'xdg-cache'), XDG_DATA_HOME: join(profile, 'xdg-data') }
      : {},
  };
}

// A profile stays with the browser that created it.
async function claimProfile(plan: Plan) {
  const marker = join(plan.profile, '.browser-pact-browser');
  if (existsSync(marker)) {
    const owner = (await readFile(marker, 'utf8')).trim();
    if (owner !== plan.browser) {
      throw new IsolatedRefusal(`The profile "${plan.name}" belongs to ${owner}, not ${plan.browser}. Pick another name.`);
    }
  } else {
    await mkdir(plan.profile, { recursive: true, mode: 0o700 });
    await writeFile(marker, plan.browser + '\n');
  }
}

/** Live processes, or nothing when ps fails; each with its start time, because a process ID can be given out again. */
async function liveProcesses() {
  const { stdout } = await promisify(execFile)('/bin/ps', ['-A', '-o', 'pid=,ppid=,stat=,lstart='],
    { env: { LC_ALL: 'C' }, maxBuffer: 16 * 1024 * 1024 }).catch(() => ({ stdout: '' }));
  if (!stdout) return;
  return stdout.trim().split('\n').flatMap((line) => {
    const [pid, parent, state, ...started] = line.trim().split(/\s+/);
    return state.startsWith('Z') ? [] : [{ pid: Number(pid), parent: Number(parent), started: started.join(' ') }];
  });
}

/** Remembers the processes below `root`, because they get another parent when it ends. */
function watchHelpers(root: number | undefined) {
  const helpers = new Map<string, number>();
  const key = ({ pid, started }: { pid: number; started: string }) => `${pid} ${started}`;
  async function look() {
    const live = await liveProcesses() ?? [];
    const own = live.filter(({ pid }) => pid === root);
    for (const { pid } of own) own.push(...live.filter(({ parent }) => parent === pid));
    for (const entry of own.slice(1)) helpers.set(key(entry), entry.pid);
  }
  return {
    look,
    async watch(signal: AbortSignal) {
      while (!signal.aborted) {
        await look();
        await delay(500, undefined, { signal }).catch(() => undefined);
      }
    },
    /** After the browser: gives the helpers a second to end by themselves, as the Broker does, and then kills them. */
    async end() {
      for (let attempt = 0; attempt < 60; attempt++) {
        const live = await liveProcesses();
        const names = live && new Set(live.map(key));
        const left = [...helpers].filter(([name]) => !names || names.has(name));
        if (!left.length) return;
        if (names && attempt >= 20) {
          for (const [, pid] of left) {
            try { process.kill(pid, 'SIGKILL'); } catch { /* It ended in the meantime. */ }
          }
        }
        await delay(50);
      }
    },
  };
}

/** Ends the browser, then the processes it started that do not end with it, such as a Broker that hangs. */
async function endBrowser(child: ChildProcess, exited: Promise<unknown>, close: () => void, helpers: ReturnType<typeof watchHelpers>) {
  const closed = (ms: number) => Promise.race([exited.then(() => true), delay(ms, false, { ref: false })]);
  await helpers.look();
  const ending = new AbortController();
  const watching = helpers.watch(ending.signal);
  // Asked through the pipe, the browser also removes its temporary folder. SIGTERM leaves that behind.
  close();
  if (!await closed(5_000)) child.kill('SIGTERM');
  if (!await closed(5_000)) child.kill('SIGKILL');
  await exited;
  ending.abort();
  await watching;
  await helpers.end();
}

export async function runIsolated(argv: string[], context: IsolatedContext) {
  const plan = planIsolated(argv, context);
  await claimProfile(plan);
  const install = await runInstall([
    '--dev', '--no-mcp-config', '--home', plan.state, '--host-dir', plan.hostDir, '--browser', plan.browser,
  ], { platform: context.platform === 'darwin' ? 'darwin' : 'linux', userHome: context.userHome, env: context.env, checkout: context.checkout });
  if (install.exitCode !== 0) throw new IsolatedRefusal(install.stderr.trim());

  const args = [
    `--user-data-dir=${plan.profile}`, '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
    '--silent-debugger-extension-api', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-brave-update',
    '--password-store=basic', '--use-mock-keychain', ...plan.headless ? ['--headless'] : [],
    ...context.env.E2E_CHROME_NO_SANDBOX === '1' ? ['--no-sandbox'] : [], plan.url ?? 'about:blank',
  ];
  // The log goes on from earlier starts, and only the report of this one counts.
  const log = join(plan.state, 'logs/broker.stderr');
  const brokerLog = () => readFile(log).catch(() => Buffer.alloc(0));
  const logged = (await brokerLog()).length;
  // No TCP port: the launcher holds both ends of the debugging pipe, and the browser exits with it.
  const child = spawn(plan.executable, args, {
    stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
    env: { ...context.env, ...plan.env, [STATE_FOLDER_ENV]: plan.state },
  });
  let stopping = false;
  const stop = () => {
    stopping = true;
    void end();
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(signal, stop);
  process.once('exit', () => child.kill('SIGTERM'));
  const exited = new Promise<number | null>((resolve) => {
    child.once('exit', resolve);
    // A browser that cannot be started never exits.
    child.once('error', () => resolve(null));
  });

  const input = child.stdio[3] as Writable;
  const output = child.stdio[4] as Readable;
  // The pipe breaks when the browser ends, and `exited` tells that.
  for (const stream of [input, output]) stream.on('error', () => undefined);
  let buffer = '';
  const replies = new Map<number, () => void>();
  output.setEncoding('utf8').on('data', (chunk: string) => {
    buffer += chunk;
    let end: number;
    while ((end = buffer.indexOf('\0')) !== -1) {
      const message = JSON.parse(buffer.slice(0, end)) as { id?: number };
      buffer = buffer.slice(end + 1);
      if (message.id !== undefined) replies.get(message.id)?.();
    }
  });
  let nextId = 0;
  const send = (method: string, params: object) => new Promise<void>((resolve) => {
    const id = ++nextId;
    replies.set(id, resolve);
    input.write(JSON.stringify({ id, method, params }) + '\0');
  });

  const helpers = watchHelpers(child.pid);
  let ending: Promise<void> | undefined;
  const end = () => ending ??= endBrowser(child, exited, () => void send('Browser.close', {}), helpers);

  const timeout = context.readyTimeoutMs ?? 30_000;
  const waiting = new AbortController();
  const { signal } = waiting;
  void helpers.watch(signal);
  const report = async () => {
    await send('Browser.getVersion', {});
    await send('Extensions.loadUnpacked', { path: join(context.checkout, 'dist/extension') });
    while (!(await brokerLog()).includes('Extension ready', logged)) await delay(100, undefined, { signal });
  };
  const problem = await Promise.race([
    report(),
    exited.then(() => 'The browser closed before the Broker reported the extension.'),
    delay(timeout, `The Broker did not report the extension within ${timeout / 1000} seconds.`, { signal }),
  ]);
  waiting.abort();
  if (problem && !stopping) {
    await end();
    // Nothing of the browser may keep the launcher open.
    input.destroy();
    output.destroy();
    throw new IsolatedRefusal(problem);
  }
  if (stopping) return exited;

  const server = join(context.checkout, 'mcp/server.ts');
  console.log(`${browserLabel[plan.browser]} is running with its own profile in ${plan.profile}.`);
  console.log('To point an Agent at it, run:');
  console.log(`  claude mcp add ${MCP_SERVER_NAME}-${plan.name} -- env ${STATE_FOLDER_ENV}=${shellQuote(plan.state)} ${shellQuote(process.execPath)} ${shellQuote(server)}`);
  console.log('Press Ctrl-C to close it.');
  return exited;
}
