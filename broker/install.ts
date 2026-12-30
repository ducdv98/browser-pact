import { randomBytes } from 'node:crypto';
import { accessSync, constants, existsSync, lstatSync, readFileSync, readdirSync, readlinkSync, statSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';
import { EXTENSION_ID, FIREFOX_EXTENSION_ID, MCP_SERVER_NAME, NATIVE_HOST_NAME, resolveStateFolder } from '../shared/identity.ts';
import { readTar } from '../shared/tar.ts';
import { findFirefox, isSnapFirefox, PROFILE_FOLDER, profileUse } from '../firefox/profile.ts';
import { BROWSER_KEYS, browserLabel, findBrowser, firefoxHostDirectory, nativeHostDirectory, shellQuote } from './browsers.ts';
import type { BrowserKey, Platform } from './browsers.ts';
import {
  EXTENSION_FOLDERS, MANAGED_MARKER, acquireUpdateLock, replaceExtensionFolder, switchCurrent, unpackVersion, writeDurable,
} from './update-layout.ts';

export { nativeHostDirectory, shellQuote };

export interface InstallContext {
  platform: Platform;
  userHome: string;
  env: NodeJS.ProcessEnv;
  checkout: string;
  /** A built release tarball. When missing, the installer builds one from the checkout. */
  releaseArchive?: Buffer;
}

export interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

class Refusal extends Error {}

interface Options {
  home: string;
  browser: BrowserKey | 'firefox';
  hostDir: string;
  dev: boolean;
  uninstall: boolean;
  mcpConfig: boolean;
}

function parseOptions(argv: string[], context: InstallContext): Options {
  let values: ReturnType<typeof parseArgs>['values'];
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        home: { type: 'string' }, browser: { type: 'string' }, 'host-dir': { type: 'string' },
        'user-data-dir': { type: 'string' }, dev: { type: 'boolean' }, uninstall: { type: 'boolean' },
        'no-mcp-config': { type: 'boolean' },
      },
      strict: true,
    }));
  } catch (error) {
    throw new Refusal(error instanceof Error ? error.message : 'Invalid options.');
  }
  const browser = (values.browser ?? 'chrome') as Options['browser'];
  if (browser !== 'firefox' && !BROWSER_KEYS.includes(browser)) {
    throw new Refusal(`--browser must be one of ${[...BROWSER_KEYS, 'firefox'].join(', ')}.`);
  }
  if (browser === 'firefox' && values['user-data-dir'] !== undefined) {
    throw new Refusal('--user-data-dir does not apply to Firefox: its Agents use the browser-pact profile in the state folder.');
  }
  if (values['host-dir'] !== undefined && values['user-data-dir'] !== undefined) {
    throw new Refusal('--host-dir and --user-data-dir name different registration targets; give only one.');
  }
  const hostDir = values['host-dir'] !== undefined
    ? resolve(values['host-dir'] as string)
    : values['user-data-dir'] !== undefined
      ? join(resolve(values['user-data-dir'] as string), 'NativeMessagingHosts')
      : browser === 'firefox'
        ? firefoxHostDirectory(context.userHome)
        : nativeHostDirectory({ browser, platform: context.platform, userHome: context.userHome, env: context.env });
  return {
    home: resolve((values.home as string | undefined) ?? resolveStateFolder(context.userHome, context.env)),
    browser, hostDir, dev: values.dev === true, uninstall: values.uninstall === true, mcpConfig: values['no-mcp-config'] !== true,
  };
}

const kind = (path: string) => {
  try {
    const stat = lstatSync(path);
    return stat.isSymbolicLink() ? 'symlink' : stat.isDirectory() ? 'directory' : 'file';
  } catch {
    return 'missing';
  }
};

const launcherPath = (home: string) => join(home, 'bin/browser-pact-broker');

function readJson(path: string): Record<string, any> | undefined {
  if (kind(path) === 'missing') return undefined;
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new Refusal(`${path} is not valid JSON; fix it and run the installer again.`);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Refusal(`${path} must hold a JSON object.`);
  return value as Record<string, any>;
}

/** A JSON object as far as the file can be read as one. */
function settingsFile(path: string): Record<string, unknown> | undefined {
  try {
    const value = JSON.parse(readFileSync(path, 'utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Only a Firefox install refuses settings that cannot be read: others do not read them. */
const settingsOf = (home: string) => settingsFile(join(home, 'settings.json'));

/** What the Firefox installer leaves in the state folder, so that the folder is known to hold its installation. */
const FIREFOX_MARKER = '.firefox-installation';
const isFirefoxInstallation = (home: string) => kind(join(home, FIREFOX_MARKER)) === 'file';

/** The browser that the installation in a state folder serves, if there is one. */
function installedFor(home: string) {
  if (isFirefoxInstallation(home)) return 'firefox';
  if (kind(launcherPath(home)) === 'missing') return undefined;
  return settingsOf(home)?.browser === 'firefox' ? 'firefox' : 'chromium';
}

/** A native host manifest that this installation wrote, or a leftover of ours whose launcher is gone. */
function ownsFirefoxManifest(manifest: string, home: string) {
  if (kind(manifest) !== 'file') return false;
  let value: any;
  try {
    value = JSON.parse(readFileSync(manifest, 'utf8'));
  } catch {
    return false;
  }
  return value?.name === NATIVE_HOST_NAME && value.type === 'stdio'
    && Array.isArray(value.allowed_extensions) && value.allowed_extensions.join() === FIREFOX_EXTENSION_ID
    && (value.path === launcherPath(home)
      || value.description === 'browser-pact broker' && typeof value.path === 'string' && !existsSync(value.path));
}

function isProgram(path: string) {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** Refuses, before any write, what would damage the `.mcp.json` of the checkout or another installation's entry in it. */
function planMcpConfig(options: Options, context: InstallContext) {
  if (!options.mcpConfig) return;
  const path = join(context.checkout, '.mcp.json');
  if (kind(path) === 'missing') return;
  if (!existsSync(path)) throw new Refusal(`${path} is a link that leads nowhere; fix it and run the installer again.`);
  const config = readJson(path);
  const other = config?.mcpServers?.[MCP_SERVER_NAME]?.env?.BROWSER_PACT_HOME;
  if (options.browser !== 'firefox' && typeof other === 'string' && other !== options.home && installedFor(other) === 'firefox') {
    throw new Refusal(`${path} names ${MCP_SERVER_NAME} for the Firefox installation in ${other}, and this install would `
      + 'replace it. Run again with --no-mcp-config and register this one under another name.');
  }
}

function planFirefox(options: Options, context: InstallContext) {
  const { home } = options;
  if (context.platform !== 'linux') throw new Refusal('Firefox support needs Linux.');
  if (installedFor(home) === 'chromium') {
    throw new Refusal(`${home} holds an installation for Chrome, Brave, Edge or Chromium, and one installation serves one `
      + 'browser. Pass --home with another folder, or uninstall that one first.');
  }
  readJson(join(home, 'settings.json'));
  const named = context.env.BROWSER_PACT_FIREFOX;
  if (named && !isProgram(resolve(named))) {
    throw new Refusal(`BROWSER_PACT_FIREFOX names ${resolve(named)}, which is not a program that can be run. `
      + 'Set it to the Firefox executable, or unset it.');
  }
  const manifest = join(options.hostDir, `${NATIVE_HOST_NAME}.json`);
  if (kind(manifest) !== 'missing' && !ownsFirefoxManifest(manifest, home)) {
    throw new Refusal(`${manifest} was not written by this installation. If it is an installation in another state folder, `
      + 'uninstall that one with its --home; otherwise move the file aside.');
  }
  const profile = join(home, PROFILE_FOLDER);
  if (!['missing', 'directory'].includes(kind(profile))) {
    throw new Refusal(`${profile} is not a folder, so it was not made by browser-pact. Move it aside first.`);
  }
}

// Every refusal is decided here, before any write.
function planRefusals(options: Options, version: string | undefined) {
  const { home } = options;
  if (options.dev) return;
  if (kind(join(home, 'versions')) === 'directory' && !existsSync(join(home, 'versions', MANAGED_MARKER))) {
    throw new Refusal(`${join(home, 'versions')} was not made by browser-pact (no managed marker). Move it aside or pick another --home.`);
  }
  const target = version ? join(home, 'versions', version) : undefined;
  if (target && kind(target) !== 'missing' && !existsSync(join(target, MANAGED_MARKER))) {
    throw new Refusal(`${target} is not managed by browser-pact (no managed marker). Move it aside first.`);
  }
  const current = kind(join(home, 'current'));
  if (current !== 'missing' && current !== 'symlink') {
    throw new Refusal(`${join(home, 'current')} is not a symlink, so it was not made by browser-pact. Move it aside first.`);
  }
  for (const folder of EXTENSION_FOLDERS) {
    if (kind(join(home, folder)) !== 'missing' && !existsSync(join(home, folder, 'release.json'))) {
      throw new Refusal(`${join(home, folder)} has no release.json, so it was not made by browser-pact. Move it aside first.`);
    }
  }
}

function launcherScript(options: Options, execPath: string) {
  const { home } = options;
  const log = shellQuote(join(home, 'logs/broker.stderr'));
  const node = shellQuote(execPath);
  const lines = ['#!/bin/sh', `BROWSER_PACT_HOME=${shellQuote(home)}`, 'export BROWSER_PACT_HOME'];
  if (!options.dev) {
    const recover = shellQuote(join(home, 'bin/recover.mjs'));
    lines.push(`${node} ${recover} 2>> ${log} || true`);
  }
  const broker = options.dev ? join(home, 'bin/broker.mjs') : join(home, 'current/broker.mjs');
  lines.push(`exec ${node} ${shellQuote(broker)} "$@" 2>> ${log}`);
  return lines.join('\n') + '\n';
}

async function buildLocalRelease(checkout: string) {
  const { buildRelease } = await import('../scripts/build-release.ts');
  const output = await mkdtemp(join(tmpdir(), 'bp-release-'));
  try {
    const { tarballPath } = await buildRelease({ outputDir: output, tag: `v${JSON.parse(readFileSync(join(checkout, 'package.json'), 'utf8')).version}` });
    return await readFile(tarballPath);
  } finally {
    await rm(output, { recursive: true, force: true });
  }
}

async function ensureDirectory(path: string) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  await chmod(path, 0o700);
}

async function createState(options: Options) {
  const { home } = options;
  for (const folder of ['', 'run', 'bin', 'logs', 'reports', 'recordings', 'captures']) await ensureDirectory(join(home, folder));
  if (!existsSync(join(home, 'token'))) {
    await writeFile(join(home, 'token'), randomBytes(32).toString('hex') + '\n', { mode: 0o600 });
  }
  if (!existsSync(join(home, 'settings.json'))) await writeFile(join(home, 'settings.json'), '{}\n', { mode: 0o600 });
}

const writeSettings = (home: string, settings: object) =>
  writeDurable(join(home, 'settings.json'), JSON.stringify(settings, null, 2) + '\n');

async function registerHost(options: Options, launcher: string) {
  await mkdir(options.hostDir, { recursive: true });
  await writeFile(join(options.hostDir, `${NATIVE_HOST_NAME}.json`), JSON.stringify({
    name: NATIVE_HOST_NAME, description: 'browser-pact broker', path: launcher, type: 'stdio',
    ...options.browser === 'firefox'
      ? { allowed_extensions: [FIREFOX_EXTENSION_ID] }
      : { allowed_origins: [`chrome-extension://${EXTENSION_ID}/`] },
  }, null, 2) + '\n', { mode: 0o600 });
}

/** The name in `.mcp.json`. An entry for another browser's installation keeps the usual one. */
function mcpServerName(checkout: string, options: Options) {
  if (options.browser !== 'firefox') return MCP_SERVER_NAME;
  const other = readJson(join(checkout, '.mcp.json'))?.mcpServers?.[MCP_SERVER_NAME]?.env?.BROWSER_PACT_HOME;
  return typeof other === 'string' && other !== options.home && installedFor(other) === 'chromium'
    ? `${MCP_SERVER_NAME}-firefox` : MCP_SERVER_NAME;
}

async function writeMcpConfig(checkout: string, name: string, options: Options, serverPath: string, execPath: string) {
  const path = join(checkout, '.mcp.json');
  const config: { mcpServers?: Record<string, unknown> } = readJson(path) ?? {};
  config.mcpServers = {
    ...config.mcpServers,
    [name]: { command: execPath, args: [serverPath], env: { BROWSER_PACT_HOME: options.home } },
  };
  await writeFile(path, JSON.stringify(config, null, 2) + '\n');
}

function otherRegistrations(options: Options, context: InstallContext) {
  return BROWSER_KEYS.filter((browser) => browser !== options.browser).filter((browser) => {
    const directory = nativeHostDirectory({ browser, platform: context.platform, userHome: context.userHome, env: context.env });
    return directory !== options.hostDir && existsSync(join(directory, `${NATIVE_HOST_NAME}.json`));
  });
}

function firefoxWarnings(home: string, env: NodeJS.ProcessEnv) {
  let executable: string;
  try {
    executable = findFirefox(home, env);
  } catch (error) {
    return [`Warning: ${(error as Error).message} Run the doctor after that.`];
  }
  return isSnapFirefox(executable)
    ? [`Warning: ${executable} is a Snap package, which cannot open the browser-pact profile or reach the Broker. `
      + 'Install Firefox another way and set BROWSER_PACT_FIREFOX to it.']
    : [];
}

async function install(options: Options, context: InstallContext): Promise<CommandResult> {
  const { home } = options;
  const execPath = process.execPath;
  const warnings: string[] = [];
  let files: Map<string, Buffer> | undefined;
  let version: string | undefined;
  if (!options.dev) {
    const archive = context.releaseArchive ?? await buildLocalRelease(context.checkout);
    const entries = await readTar(archive);
    files = new Map(entries.filter((entry) => entry.type === 'file').map((entry) => [entry.path, entry.bytes!]));
    const manifest = files.get('manifest.json');
    if (!manifest) throw new Refusal('The release archive has no manifest.json.');
    version = JSON.parse(manifest.toString('utf8')).version as string;
    if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Refusal('The release archive has an invalid version.');
  }
  const firefox = options.browser === 'firefox';
  const built = firefox ? 'dist/extension-firefox' : 'dist/extension';
  const extensionFolder = options.dev ? join(context.checkout, built) : join(home, 'extension');
  if (options.dev) {
    if (!existsSync(join(context.checkout, built, 'manifest.json'))) {
      throw new Refusal('The extension is not built. Run `npm run build` first.');
    }
    for (const entry of ['broker/broker.ts', 'mcp/server.ts']) {
      if (!existsSync(join(context.checkout, entry))) throw new Refusal(`${entry} is missing from ${context.checkout}.`);
    }
  }
  planRefusals(options, version);
  if (firefox) {
    planFirefox(options, context);
    if (files && !files.has('extension-firefox/manifest.json')) throw new Refusal('The release has no Firefox extension.');
  } else if (isFirefoxInstallation(home)) {
    // A state folder that only says `firefox` in its settings was set up by hand, and may take this install.
    throw new Refusal(`${home} holds an installation for Firefox, and one installation serves one browser. Pass --home with `
      + 'another folder, or remove that one first with --uninstall --browser firefox.');
  }
  planMcpConfig(options, context);
  const settings = settingsOf(home);
  const mcpName = mcpServerName(context.checkout, options);

  await ensureDirectory(home);
  const release = await acquireUpdateLock(home);
  try {
    await createState(options);
    if (firefox) {
      // First, so that an install that stops half way can still be removed.
      await writeFile(join(home, FIREFOX_MARKER), '', { mode: 0o600 });
      await ensureDirectory(join(home, PROFILE_FOLDER));
      // The Agent client does not pass this variable on, so the path is kept for later.
      const path = context.env.BROWSER_PACT_FIREFOX;
      await writeSettings(home, { ...settings, browser: 'firefox', ...path ? { firefoxPath: resolve(path) } : {} });
    }
    if (options.dev) {
      const result = await build({
        absWorkingDir: context.checkout, entryPoints: ['broker/broker.ts'], bundle: true, platform: 'node',
        format: 'esm', target: 'node24', write: false, logLevel: 'silent',
        banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
      });
      await writeFile(join(home, 'bin/broker.mjs'), result.outputFiles[0].contents, { mode: 0o600 });
    } else {
      await ensureDirectory(join(home, 'versions'));
      await writeFile(join(home, 'versions', MANAGED_MARKER), '', { mode: 0o600 });
      const existing = join(home, 'versions', version!, 'manifest.json');
      const same = existsSync(existing) && readFileSync(existing).equals(files!.get('manifest.json')!);
      if (!same) await unpackVersion(home, version!, files!);
      await writeFile(join(home, 'bin/recover.mjs'), files!.get('bin/recover.mjs') ?? '', { mode: 0o600 });
      await replaceExtensionFolder(home, version!, files!);
      await switchCurrent(home, version!);
      if (!existsSync(join(home, 'update.json'))) {
        await writeDurable(join(home, 'update.json'), JSON.stringify({ highestSeen: version, badVersions: {}, lastCheckAt: 0 }) + '\n');
      }
    }
    const launcher = launcherPath(home);
    await writeFile(launcher, launcherScript(options, execPath), { mode: 0o700 });
    await chmod(launcher, 0o700);
    await registerHost(options, launcher);
    const serverPath = options.dev ? join(context.checkout, 'mcp/server.ts') : join(home, 'current/mcp/server.mjs');
    if (options.mcpConfig) await writeMcpConfig(context.checkout, mcpName, options, serverPath, execPath);

    const others = firefox ? [] : otherRegistrations(options, context);
    if (others.length) {
      warnings.push(`Warning: the Broker is also registered for ${others.map((browser) => browserLabel[browser]).join(', ')}. ` +
        'Only the first browser started serves the socket; a second one does nothing until the first closes.');
    }
    if (options.browser === 'chromium') {
      const executable = findBrowser('chromium', context.platform, context.env) ?? '';
      if (/\/snap\//.test(executable)) {
        warnings.push('Warning: this Chromium is a Snap package. Snap confinement likely blocks native messaging, so the extension will not reach the Broker. Use a non-Snap browser.');
      }
    }
    if (firefox) warnings.push(...firefoxWarnings(home, context.env));
    const stateDefault = resolveStateFolder(context.userHome, context.env);
    const homeOption = home === stateDefault ? '' : ` --home ${shellQuote(home)}`;
    const prefix = home === stateDefault ? '' : `env BROWSER_PACT_HOME=${shellQuote(home)} `;
    const stdout = [
      `Installed browser-pact${version ? ` ${version}` : ' (development)'} in ${home}.`,
      `Registered the Broker for ${options.browser === 'firefox' ? 'Firefox' : browserLabel[options.browser]} in ${options.hostDir}.`,
      ...options.mcpConfig ? [`Wrote ${join(context.checkout, '.mcp.json')}.`] : [],
      '',
      ...firefox ? [
        `Made the browser-pact profile ${join(home, PROFILE_FOLDER)}. Your own Firefox profiles are not touched.`,
        'To sign in to the sites the Agent needs, run this, sign in, and close that window:',
        `  npm run firefox:sign-in${homeOption ? ` --${homeOption}` : ''}`,
        'Check the installation with:',
        `  npm run doctor -- --browser firefox${homeOption}`,
      ] : [
        'One manual step: open chrome://extensions, turn on Developer mode, choose Load unpacked',
        `and pick this folder:\n  ${extensionFolder}`,
      ],
      '',
      'To use browser-pact from any folder, run:',
      `  claude mcp add --scope user ${mcpName} -- ${prefix}${shellQuote(execPath)} ${shellQuote(serverPath)}`,
      ...warnings.length ? ['', ...warnings] : [],
      '',
    ].join('\n');
    return { exitCode: 0, stdout, stderr: warnings.join('\n') };
  } finally {
    await release();
  }
}

/** The launcher that an installer wrote for this state folder. */
function ownsLauncher(home: string) {
  const path = launcherPath(home);
  return kind(path) === 'file' && readFileSync(path, 'utf8').includes(`\nBROWSER_PACT_HOME=${shellQuote(home)}\n`);
}

/**
 * Removes from a state folder only what browser-pact can be shown to have written: the folder may be one that other
 * programs use too.
 */
async function removeFirefoxState(home: string, remove: (path: string) => Promise<void>) {
  const launcher = ownsLauncher(home);
  if (!launcher && !isFirefoxInstallation(home)) return;
  const emptied = (name: string) => rmdir(join(home, name)).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTEMPTY') throw error;
  });
  const current = join(home, 'current');
  if (kind(current) === 'symlink' && readlinkSync(current).startsWith('versions/')) await remove(current);
  for (const folder of EXTENSION_FOLDERS) {
    if (settingsFile(join(home, folder, 'release.json'))?.version) await remove(join(home, folder));
  }
  if (existsSync(join(home, 'versions', MANAGED_MARKER))) await remove(join(home, 'versions'));
  if (launcher) for (const name of ['browser-pact-broker', 'broker.mjs', 'recover.mjs']) await remove(join(home, 'bin', name));
  await emptied('bin');
  const run = join(home, 'run');
  const ours = /^(broker\.sock|firefox-holder\.sock|focus-guard\.json|\.firefox-start|\.socket-recovery|started-\d+\.\d+\.\d+)$/;
  if (kind(run) === 'directory') for (const name of readdirSync(run)) if (ours.test(name)) await remove(join(run, name));
  await emptied('run');
  const token = join(home, 'token');
  if (kind(token) === 'file' && /^[0-9a-f]{64}\n?$/i.test(readFileSync(token, 'utf8'))) await remove(token);
  if (settingsFile(join(home, 'update.json'))?.highestSeen) await remove(join(home, 'update.json'));
  await remove(join(home, FIREFOX_MARKER));
}

async function uninstall(options: Options, context: InstallContext): Promise<CommandResult> {
  const { home } = options;
  const removed: string[] = [];
  const remove = async (path: string) => {
    if (kind(path) === 'missing') return;
    await rm(path, { recursive: true, force: true });
    removed.push(path);
  };
  const firefox = options.browser === 'firefox';
  if (!firefox && isFirefoxInstallation(home)) {
    throw new Refusal(`${home} holds an installation for Firefox. Remove it with --uninstall --browser firefox --home `
      + `${shellQuote(home)}.`);
  }
  // Removing Firefox leaves alone a state folder that serves another browser.
  const foreign = firefox && installedFor(home) === 'chromium';
  if (!foreign && profileUse(join(home, PROFILE_FOLDER))) {
    throw new Refusal('Close the Firefox windows of the browser-pact profile first.');
  }
  const manifest = join(options.hostDir, `${NATIVE_HOST_NAME}.json`);
  if (firefox ? ownsFirefoxManifest(manifest, home)
    : existsSync(manifest) && JSON.parse(readFileSync(manifest, 'utf8')).name === NATIVE_HOST_NAME) await remove(manifest);
  if (existsSync(home) && !foreign && (!firefox || ownsLauncher(home) || isFirefoxInstallation(home))) {
    const release = await acquireUpdateLock(home);
    try {
      if (firefox) await removeFirefoxState(home, remove);
      else await remove(join(home, 'current'));
      if (!firefox) {
        for (const folder of EXTENSION_FOLDERS) {
          if (existsSync(join(home, folder, 'release.json'))) await remove(join(home, folder));
        }
        if (existsSync(join(home, 'versions', MANAGED_MARKER))) await remove(join(home, 'versions'));
        for (const name of ['bin', 'run', 'token', 'update.json']) await remove(join(home, name));
      }
      const settings = firefox ? settingsOf(home) : undefined;
      if (settings?.browser === 'firefox') {
        const { browser: _, ...rest } = settings;
        await writeSettings(home, rest);
      }
    } finally {
      await release();
    }
    await remove(join(home, 'update.lock'));
  }
  const mcp = join(context.checkout, '.mcp.json');
  if (options.mcpConfig && !foreign && existsSync(mcp)) {
    try {
      const config = JSON.parse(readFileSync(mcp, 'utf8')) as { mcpServers?: Record<string, unknown> };
      const servers = config.mcpServers as Record<string, { env?: { BROWSER_PACT_HOME?: string } }> | undefined;
      const names = !servers ? [] : firefox
        ? [MCP_SERVER_NAME, `${MCP_SERVER_NAME}-firefox`].filter((name) => servers[name]?.env?.BROWSER_PACT_HOME === home)
        : [MCP_SERVER_NAME].filter((name) => name in servers);
      if (names.length) {
        for (const name of names) delete servers![name];
        if (Object.keys(servers!).length === 0 && Object.keys(config).length === 1) await remove(mcp);
        else await writeFile(mcp, JSON.stringify(config, null, 2) + '\n');
      }
    } catch {
      // A file that is not ours to parse is left alone.
    }
  }
  const kept = ['logs', 'reports', 'recordings', 'captures', 'isolated', PROFILE_FOLDER, 'settings.json'].filter((name) => existsSync(join(home, name)));
  return {
    exitCode: 0,
    stdout: [`Removed ${removed.length} item${removed.length === 1 ? '' : 's'} made by the installer.`,
      ...removed.map((path) => `  ${path}`),
      ...foreign ? [`${home} serves another browser, so nothing in it was removed.`] : [],
      kept.length ? `Kept your data in ${home}: ${kept.join(', ')}. The browser profile was not touched.` : 'The browser profile was not touched.',
      ''].join('\n'),
    stderr: '',
  };
}

export async function runInstall(argv: string[], context: InstallContext): Promise<CommandResult> {
  try {
    const options = parseOptions(argv, context);
    return options.uninstall ? await uninstall(options, context) : await install(options, context);
  } catch (error) {
    const message = error instanceof Refusal ? `Refused: ${error.message}`
      : `Install failed: ${error instanceof Error ? error.message : String(error)}`;
    return { exitCode: 1, stdout: '', stderr: message + '\n' };
  }
}
