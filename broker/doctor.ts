import { execFile } from 'node:child_process';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { promisify } from 'node:util';
import { EXTENSION_ID, NATIVE_HOST_NAME, resolveStateFolder } from '../shared/identity.ts';
import { PROTOCOL_VERSION } from '../shared/protocol.ts';
import { BROWSER_KEYS, browserLabel, browserPathVariable, findBrowser, nativeHostDirectory } from './browsers.ts';
import type { BrowserKey, Platform } from './browsers.ts';

export interface DoctorContext {
  platform: string;
  nodeVersion: string;
  userHome: string;
  checkout: string;
  env: NodeJS.ProcessEnv;
}

interface Check {
  name: string;
  ok: boolean;
  detail: string;
  next?: string;
}

const run = promisify(execFile);
const MIN_BROWSER = 125;
const MIN_NODE = 24;

async function browserVersion(executable: string) {
  try {
    const { stdout } = await run(executable, ['--version'], { timeout: 10_000 });
    return stdout.match(/\d+(?:\.\d+)+/)?.[0];
  } catch {
    return undefined;
  }
}

interface BrokerAnswer {
  extensionReady: boolean;
  extensionVersion?: string | null;
  browser?: string;
  update?: { state: string; reason?: string };
}

async function askBroker(home: string, token: string): Promise<BrokerAnswer | undefined> {
  return new Promise((resolveAnswer) => {
    const socket = createConnection(join(home, 'run/broker.sock'));
    let buffer = '';
    const done = (answer?: BrokerAnswer) => { socket.destroy(); resolveAnswer(answer); };
    const timer = setTimeout(() => done(), 3_000);
    timer.unref();
    socket.on('error', () => done());
    socket.on('connect', () => {
      socket.write(JSON.stringify({
        t: 'hello', protocol: PROTOCOL_VERSION, token, agentKey: `doctor-${process.pid}`, agentName: 'doctor',
      }) + '\n');
    });
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const line = buffer.split('\n')[0];
      if (!buffer.includes('\n')) return;
      try {
        const message = JSON.parse(line);
        if (message.t !== 'welcome') return done();
        const browser = typeof message.browser === 'string' ? message.browser : message.browser?.key;
        done({
          extensionReady: message.extensionReady === true,
          extensionVersion: message.extensionVersion, browser, update: message.update,
        });
      } catch {
        done();
      }
    });
  });
}

export async function runDoctor(argv: string[], context: DoctorContext) {
  const { values } = parseArgs({
    args: argv,
    options: { home: { type: 'string' }, browser: { type: 'string' }, 'host-dir': { type: 'string' } },
    strict: true,
  });
  const home = resolve(values.home ?? resolveStateFolder(context.userHome, context.env));
  const browser = (values.browser ?? 'chrome') as BrowserKey;
  if (!BROWSER_KEYS.includes(browser)) {
    return { exitCode: 1, stdout: '', stderr: `--browser must be one of ${BROWSER_KEYS.join(', ')}.\n` };
  }
  const label = browserLabel[browser];
  const hostDir = values['host-dir'] !== undefined ? resolve(values['host-dir']) : nativeHostDirectory({
    browser, platform: context.platform === 'darwin' ? 'darwin' : 'linux' as Platform,
    userHome: context.userHome, env: context.env,
  });
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail: string, next?: string) => checks.push({ name, ok, detail, next });

  const supported = context.platform === 'linux' || context.platform === 'darwin';
  add('Platform', supported, supported ? (context.platform === 'darwin' ? 'macOS' : 'Linux') : `${context.platform} is not supported`,
    'Use macOS or Linux.');
  if (context.platform === 'linux') {
    const display = context.env.WAYLAND_DISPLAY ? 'Wayland' : context.env.DISPLAY ? 'X11' : undefined;
    add('Display', display !== undefined, display ?? 'no display found',
      'Start the browser inside a desktop session (Wayland or X11), or run it under Xvfb.');
  }
  const major = Number.parseInt(context.nodeVersion, 10);
  add('Node', major >= MIN_NODE, `Node ${context.nodeVersion}`, `Install or upgrade to Node ${MIN_NODE} or later and use it for browser-pact.`);

  const executable = findBrowser(browser, context.platform, context.env);
  const variable = browserPathVariable(browser);
  if (!executable || !existsSync(executable)) {
    add(label, false, `${label} was not found`, `Install ${label} or set ${variable} to its executable.`);
  } else {
    const version = await browserVersion(executable);
    const number = Number.parseInt(version ?? '', 10);
    add(label, number >= MIN_BROWSER, version ? `${label} ${version}` : `${label} did not report a version`,
      `Upgrade ${label} to ${MIN_BROWSER} or later, or set ${variable} to a newer executable.`);
  }

  add('Dependencies', existsSync(join(context.checkout, 'node_modules/@modelcontextprotocol/sdk')), 'checkout dependencies',
    'Run `npm ci` in the browser-pact folder.');

  const tokenPath = join(home, 'token');
  let token = '';
  if (!existsSync(tokenPath)) {
    add('Token', false, 'token file is missing', 'Run `npm run install:host` to create it.');
  } else if ((lstatSync(tokenPath).mode & 0o777) !== 0o600) {
    add('Token', false, 'token file is readable by others', `Run chmod 0600 ${tokenPath} (owner-only).`);
  } else {
    token = readFileSync(tokenPath, 'utf8').trim();
    add('Token', true, 'present, owner-only');
  }

  const manifestPath = join(hostDir, `${NATIVE_HOST_NAME}.json`);
  let launcher = '';
  try {
    const registered = JSON.parse(readFileSync(manifestPath, 'utf8'));
    launcher = registered.path;
    const origin = `chrome-extension://${EXTENSION_ID}/`;
    if (!registered.allowed_origins?.includes(origin)) throw new Error('origin');
  } catch {
    launcher = '';
  }
  add('Launcher', launcher !== '' && existsSync(launcher),
    launcher ? launcher : `no registration for ${label} in ${hostDir}`,
    `Run \`npm run install:host -- --browser ${browser}\` to register the Broker.`);

  const releaseExtension = join(home, 'extension');
  const builtExtension = join(context.checkout, 'dist/extension');
  const extensionFolder = existsSync(join(releaseExtension, 'manifest.json')) ? releaseExtension
    : existsSync(join(builtExtension, 'manifest.json')) ? builtExtension : undefined;
  add('Extension files', extensionFolder !== undefined, extensionFolder ?? 'no installed release or built extension',
    'Run `npm run install:host` (or `npm run build` for a development install).');

  const answer = token ? await askBroker(home, token) : undefined;
  const connected = answer?.extensionReady === true;
  add('Extension connected', connected,
    connected ? `extension ${answer?.extensionVersion ?? ''} connected`.replace('  ', ' ') : 'the Broker did not report an extension',
    `Open ${label}, turn on Developer mode at chrome://extensions, choose Load unpacked and pick ${extensionFolder ?? releaseExtension}. Then run doctor again.`);
  if (answer) {
    const serving = answer.browser && answer.browser in browserLabel ? browserLabel[answer.browser as BrowserKey] : answer.browser ?? 'an unknown browser';
    add('Serving browser', true, `${serving} serves Agents${serving !== label ? ` (not ${label})` : ''}`);
    const update = answer.update;
    add('Updates', true, update ? `updates ${update.state}${update.reason ? `: ${update.reason}` : ''}` : 'updates state unknown');
  }

  const lines = checks.map((check) => `${check.ok ? 'ok  ' : 'fail'} ${check.name}: ${check.detail}${check.ok ? '' : ` — next: ${check.next}`}`);
  const failed = checks.some((check) => !check.ok);
  return { exitCode: failed ? 1 : 0, stdout: lines.join('\n') + '\n', stderr: '' };
}
