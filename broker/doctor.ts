import { execFile } from 'node:child_process';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { promisify } from 'node:util';
import { findFirefox, isSnapFirefox, LOST_FIREFOX, MIN_FIREFOX, PROFILE_FOLDER, profileUse } from '../firefox/profile.ts';
import { HOLDER_SOCKET } from '../firefox/holder-wire.ts';
import { EXTENSION_ID, FIREFOX_EXTENSION_ID, NATIVE_HOST_NAME, resolveStateFolder } from '../shared/identity.ts';
import { PROTOCOL_VERSION } from '../shared/protocol.ts';
import { BROWSER_KEYS, browserLabel, browserPathVariable, findBrowser, firefoxHostDirectory, nativeHostDirectory, shellQuote } from './browsers.ts';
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

function readsDevelopmentBroker(home: string) {
  try {
    return readFileSync(join(home, 'bin/browser-pact-broker'), 'utf8').includes('bin/broker.mjs');
  } catch {
    return false;
  }
}

function servesFirefox(home: string) {
  try {
    return JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8')).browser === 'firefox';
  } catch {
    return false;
  }
}

async function checkFirefox(home: string, env: NodeJS.ProcessEnv, install: string, add: (name: string, ok: boolean, detail: string, next?: string) => void) {
  const another = `Install Firefox ${MIN_FIREFOX} or later, or set BROWSER_PACT_FIREFOX to it and run \`${install}\`.`;
  let executable: string;
  try {
    executable = findFirefox(home, env);
  } catch (error) {
    return add('Firefox', false, (error as Error).message, another);
  }
  if (!existsSync(executable)) return add('Firefox', false, `${executable} was not found`, another);
  const version = await browserVersion(executable);
  if (isSnapFirefox(executable)) {
    return add('Firefox', false, `${executable} is a Snap package, which cannot open the browser-pact profile or reach the Broker`,
      another);
  }
  add('Firefox', Number.parseInt(version ?? '', 10) >= MIN_FIREFOX,
    version ? `Firefox ${version} at ${executable}${Number.parseInt(version, 10) >= MIN_FIREFOX ? '' : `; it must be ${MIN_FIREFOX} or later`}`
      : `${executable} did not report a version`, another);
}

/** What the Session holder says of its Firefox, or nothing when none is listening. */
function askHolder(home: string): Promise<{ ready: boolean; error: string } | undefined> {
  return new Promise((answered) => {
    const socket = createConnection(join(home, 'run', HOLDER_SOCKET));
    let buffer = '';
    const done = (answer?: { ready: boolean; error: string }) => { clearTimeout(timer); socket.destroy(); answered(answer); };
    // A holder that is starting Firefox answers when it is ready.
    const timer = setTimeout(() => done({ ready: false, error: 'did not answer' }), 10_000);
    socket.on('error', () => done());
    socket.on('connect', () => socket.write(JSON.stringify({ t: 'status' }) + '\n'));
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      if (!buffer.includes('\n')) return;
      try {
        const message = JSON.parse(buffer.split('\n')[0]);
        done({ ready: message.ready === true, error: String(message.error ?? 'did not start') });
      } catch {
        done({ ready: false, error: 'gave an answer that could not be read' });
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
  const requested = values.browser ?? (servesFirefox(home) ? 'firefox' : 'chrome');
  const firefox = requested === 'firefox';
  const browser = requested as BrowserKey;
  if (!firefox && !BROWSER_KEYS.includes(browser)) {
    return { exitCode: 1, stdout: '', stderr: `--browser must be one of ${[...BROWSER_KEYS, 'firefox'].join(', ')}.\n` };
  }
  const label = firefox ? 'Firefox' : browserLabel[browser];
  const hostDir = values['host-dir'] !== undefined ? resolve(values['host-dir'])
    : firefox ? firefoxHostDirectory(context.userHome) : nativeHostDirectory({
      browser, platform: context.platform === 'darwin' ? 'darwin' : 'linux' as Platform,
      userHome: context.userHome, env: context.env,
    });
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail: string, next?: string) => checks.push({ name, ok, detail, next });

  // The commands that doctor names must reach the installation that it looked at.
  const atHome = firefox && home !== resolve(resolveStateFolder(context.userHome, context.env)) ? ` --home ${shellQuote(home)}` : '';
  const install = `npm run install:host -- --browser ${requested}${atHome}`;
  const bareInstall = firefox ? install : 'npm run install:host';
  const supported = context.platform === 'linux' || context.platform === 'darwin' && !firefox;
  add('Platform', supported, supported ? (context.platform === 'darwin' ? 'macOS' : 'Linux') : `${context.platform} is not supported`,
    firefox ? 'Use Linux.' : 'Use macOS or Linux.');
  if (context.platform === 'linux') {
    const display = context.env.WAYLAND_DISPLAY ? 'Wayland' : context.env.DISPLAY ? 'X11' : undefined;
    add('Display', display !== undefined, display ?? 'no display found',
      'Start the browser inside a desktop session (Wayland or X11), or run it under Xvfb.');
  }
  const major = Number.parseInt(context.nodeVersion, 10);
  add('Node', major >= MIN_NODE, `Node ${context.nodeVersion}`, `Install or upgrade to Node ${MIN_NODE} or later and use it for browser-pact.`);

  const executable = firefox ? undefined : findBrowser(browser, context.platform, context.env);
  const variable = firefox ? '' : browserPathVariable(browser);
  if (firefox) {
    await checkFirefox(home, context.env, install, add);
  } else if (!executable || !existsSync(executable)) {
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
    add('Token', false, 'token file is missing', `Run \`${bareInstall}\` to create it.`);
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
    const allowed = firefox ? registered.allowed_extensions?.includes(FIREFOX_EXTENSION_ID)
      : registered.allowed_origins?.includes(`chrome-extension://${EXTENSION_ID}/`);
    if (!allowed) throw new Error('origin');
  } catch {
    launcher = '';
  }
  // Firefox has one manifest of this name, which the installation of another state folder may have written.
  const elsewhere = firefox && launcher !== '' && launcher !== join(home, 'bin/browser-pact-broker');
  add(firefox ? 'Native host' : 'Launcher', launcher !== '' && existsSync(launcher) && !elsewhere,
    elsewhere ? `${manifestPath} belongs to another state folder (${launcher})`
      : launcher ? launcher : `no registration for ${label} in ${hostDir}`,
    elsewhere ? `Uninstall that installation with its --home, then run \`${install}\`.`
      : `Run \`${install}\` to register the Broker.`);

  const folder = firefox ? 'extension-firefox' : 'extension';
  const releaseExtension = join(home, folder);
  const builtExtension = join(context.checkout, 'dist', folder);
  // The Session holder of a release loads only the folder in the state folder; a development install, the build.
  const development = firefox && readsDevelopmentBroker(home);
  const extensionFolder = !development && existsSync(join(releaseExtension, firefox ? 'release.json' : 'manifest.json'))
    ? releaseExtension
    : (!firefox || development) && existsSync(join(builtExtension, 'manifest.json')) ? builtExtension : undefined;
  add('Extension files', extensionFolder !== undefined, extensionFolder ?? 'no installed release or built extension',
    firefox ? development ? 'Run `npm run build`.' : `Run \`${install}\`.`
      : 'Run `npm run install:host` (or `npm run build` for a development install).');

  if (firefox) {
    add('Setting', servesFirefox(home), servesFirefox(home) ? 'Agents use Firefox' : 'settings.json does not say that Agents use Firefox',
      `Run \`${install}\`.`);
    const profile = join(home, PROFILE_FOLDER);
    const found = lstatSync(profile, { throwIfNoEntry: false });
    add('Profile', !!found?.isDirectory(), found?.isDirectory() ? profile
      : found ? `${profile} is not a folder, so it is not the browser-pact profile` : 'the browser-pact profile is missing',
    found ? `Move it aside, then run \`${install}\`.` : `Run \`${install}\`.`);
    const holder = await askHolder(home);
    const use = holder ? undefined : profileUse(profile);
    if (holder) add('Session holder', holder.ready, holder.ready ? 'running' : holder.error, 'Close and restart Firefox, then run doctor again.');
    else if (use === 'window') add('Session holder', true, 'not running; the profile is open in a window that Agents cannot use: close that window first');
    else if (use) add('Session holder', false, 'not running', LOST_FIREFOX);
    else add('Session holder', true, 'not running; the first Agent tool that needs Firefox starts it');
    // With Firefox closed there is no Broker, and nothing to connect.
    if (!holder?.ready) return report(checks);
  }

  const answer = token ? await askBroker(home, token) : undefined;
  const connected = answer?.extensionReady === true;
  add('Extension connected', connected && (!firefox || answer?.browser === 'firefox'),
    connected ? `extension ${answer?.extensionVersion ?? ''} connected`.replace('  ', ' ') : 'the Broker did not report an extension',
    firefox ? 'Close the Firefox windows of the browser-pact profile, then use an Agent tool and run doctor again.'
      : `Open ${label}, turn on Developer mode at chrome://extensions, choose Load unpacked and pick ${extensionFolder ?? releaseExtension}. Then run doctor again.`);
  if (answer) {
    const serving = answer.browser && answer.browser in browserLabel ? browserLabel[answer.browser as BrowserKey]
      : answer.browser === 'firefox' ? 'Firefox' : answer.browser ?? 'an unknown browser';
    add('Serving browser', true, `${serving} serves Agents${serving !== label ? ` (not ${label})` : ''}`);
    const update = answer.update;
    add('Updates', true, update ? `updates ${update.state}${update.reason ? `: ${update.reason}` : ''}` : 'updates state unknown');
  }

  return report(checks);
}

function report(checks: Check[]) {
  const lines = checks.map((check) => `${check.ok ? 'ok  ' : 'fail'} ${check.name}: ${check.detail}${check.ok ? '' : ` — next: ${check.next}`}`);
  const failed = checks.some((check) => !check.ok);
  return { exitCode: failed ? 1 : 0, stdout: lines.join('\n') + '\n', stderr: '' };
}
