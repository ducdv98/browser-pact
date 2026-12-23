import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { BROWSER_KEYS, browserLabel, findBrowser } from '../broker/browsers.ts';
import type { BrowserKey } from '../broker/browsers.ts';
import { runInstall, shellQuote } from '../broker/install.ts';
import { MCP_SERVER_NAME, STATE_FOLDER_ENV, resolveStateFolder } from '../shared/identity.ts';

export interface IsolatedContext {
  platform: string;
  userHome: string;
  env: NodeJS.ProcessEnv;
  checkout: string;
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
  // No TCP port: the launcher holds both ends of the debugging pipe, and the browser exits with it.
  const child = spawn(plan.executable, args, {
    stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
    env: { ...context.env, ...plan.env, [STATE_FOLDER_ENV]: plan.state },
  });
  const stop = () => child.kill('SIGTERM');
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(signal, stop);
  process.once('exit', stop);
  const exited = new Promise<number | null>((resolve) => child.once('exit', resolve));

  const input = child.stdio[3] as NodeJS.WritableStream;
  const output = child.stdio[4] as NodeJS.ReadableStream;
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
  await send('Browser.getVersion', {});
  await send('Extensions.loadUnpacked', { path: join(context.checkout, 'dist/extension') });

  const log = join(plan.state, 'logs/broker.stderr');
  const deadline = Date.now() + 30_000;
  while (!(await readFile(log, 'utf8').catch(() => '')).includes('Extension ready')) {
    if (Date.now() > deadline) throw new IsolatedRefusal('The Broker did not report the extension within 30 seconds.');
    await delay(100);
  }
  const server = join(context.checkout, 'mcp/server.ts');
  console.log(`${browserLabel[plan.browser]} is running with its own profile in ${plan.profile}.`);
  console.log('To point an Agent at it, run:');
  console.log(`  claude mcp add ${MCP_SERVER_NAME}-${plan.name} -- env ${STATE_FOLDER_ENV}=${shellQuote(plan.state)} ${shellQuote(process.execPath)} ${shellQuote(server)}`);
  console.log('Press Ctrl-C to close it.');
  return exited;
}
