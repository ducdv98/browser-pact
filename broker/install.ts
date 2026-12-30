import { randomBytes } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';
import { EXTENSION_ID, MCP_SERVER_NAME, NATIVE_HOST_NAME, resolveStateFolder } from '../shared/identity.ts';
import { readTar } from '../shared/tar.ts';
import { BROWSER_KEYS, browserLabel, findBrowser, nativeHostDirectory } from './browsers.ts';
import type { BrowserKey, Platform } from './browsers.ts';
import {
  EXTENSION_FOLDERS, MANAGED_MARKER, acquireUpdateLock, replaceExtensionFolder, switchCurrent, unpackVersion, writeDurable,
} from './update-layout.ts';

export { nativeHostDirectory };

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

const SAFE = /^[\w@%+=:,./-]+$/;
export const shellQuote = (value: string) => SAFE.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;

interface Options {
  home: string;
  browser: BrowserKey;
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
  const browser = (values.browser ?? 'chrome') as BrowserKey;
  if (!BROWSER_KEYS.includes(browser)) throw new Refusal(`--browser must be one of ${BROWSER_KEYS.join(', ')}.`);
  if (values['host-dir'] !== undefined && values['user-data-dir'] !== undefined) {
    throw new Refusal('--host-dir and --user-data-dir name different registration targets; give only one.');
  }
  const hostDir = values['host-dir'] !== undefined
    ? resolve(values['host-dir'] as string)
    : values['user-data-dir'] !== undefined
      ? join(resolve(values['user-data-dir'] as string), 'NativeMessagingHosts')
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

async function registerHost(options: Options, launcher: string) {
  await mkdir(options.hostDir, { recursive: true });
  await writeFile(join(options.hostDir, `${NATIVE_HOST_NAME}.json`), JSON.stringify({
    name: NATIVE_HOST_NAME, description: 'browser-pact broker', path: launcher, type: 'stdio',
    allowed_origins: [`chrome-extension://${EXTENSION_ID}/`],
  }, null, 2) + '\n', { mode: 0o600 });
}

async function writeMcpConfig(checkout: string, options: Options, serverPath: string, execPath: string) {
  const path = join(checkout, '.mcp.json');
  let config: { mcpServers?: Record<string, unknown> } = {};
  if (existsSync(path)) {
    try {
      config = JSON.parse(await readFile(path, 'utf8'));
    } catch {
      throw new Refusal(`${path} is not valid JSON; fix it and run the installer again.`);
    }
  }
  config.mcpServers = {
    ...config.mcpServers,
    [MCP_SERVER_NAME]: { command: execPath, args: [serverPath], env: { BROWSER_PACT_HOME: options.home } },
  };
  await writeFile(path, JSON.stringify(config, null, 2) + '\n');
}

function otherRegistrations(options: Options, context: InstallContext) {
  return BROWSER_KEYS.filter((browser) => browser !== options.browser).filter((browser) => {
    const directory = nativeHostDirectory({ browser, platform: context.platform, userHome: context.userHome, env: context.env });
    return directory !== options.hostDir && existsSync(join(directory, `${NATIVE_HOST_NAME}.json`));
  });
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
  const extensionFolder = options.dev ? join(context.checkout, 'dist/extension') : join(home, 'extension');
  if (options.dev) {
    if (!existsSync(join(context.checkout, 'dist/extension/manifest.json'))) {
      throw new Refusal('The extension is not built. Run `npm run build` first.');
    }
    for (const entry of ['broker/broker.ts', 'mcp/server.ts']) {
      if (!existsSync(join(context.checkout, entry))) throw new Refusal(`${entry} is missing from ${context.checkout}.`);
    }
  }
  planRefusals(options, version);
  if (options.mcpConfig && existsSync(join(context.checkout, '.mcp.json'))) {
    try {
      JSON.parse(readFileSync(join(context.checkout, '.mcp.json'), 'utf8'));
    } catch {
      throw new Refusal(`${join(context.checkout, '.mcp.json')} is not valid JSON; fix it and run the installer again.`);
    }
  }

  await ensureDirectory(home);
  const release = await acquireUpdateLock(home);
  try {
    await createState(options);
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
    const launcher = join(home, 'bin/browser-pact-broker');
    await writeFile(launcher, launcherScript(options, execPath), { mode: 0o700 });
    await chmod(launcher, 0o700);
    await registerHost(options, launcher);
    const serverPath = options.dev ? join(context.checkout, 'mcp/server.ts') : join(home, 'current/mcp/server.mjs');
    if (options.mcpConfig) await writeMcpConfig(context.checkout, options, serverPath, execPath);

    const others = otherRegistrations(options, context);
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
    const stateDefault = resolveStateFolder(context.userHome, context.env);
    const prefix = home === stateDefault ? '' : `env BROWSER_PACT_HOME=${shellQuote(home)} `;
    const stdout = [
      `Installed browser-pact${version ? ` ${version}` : ' (development)'} in ${home}.`,
      `Registered the Broker for ${browserLabel[options.browser]} in ${options.hostDir}.`,
      ...options.mcpConfig ? [`Wrote ${join(context.checkout, '.mcp.json')}.`] : [],
      '',
      'One manual step: open chrome://extensions, turn on Developer mode, choose Load unpacked',
      `and pick this folder:\n  ${extensionFolder}`,
      '',
      'To use browser-pact from any folder, run:',
      `  claude mcp add --scope user ${MCP_SERVER_NAME} -- ${prefix}${shellQuote(execPath)} ${shellQuote(serverPath)}`,
      ...warnings.length ? ['', ...warnings] : [],
      '',
    ].join('\n');
    return { exitCode: 0, stdout, stderr: warnings.join('\n') };
  } finally {
    await release();
  }
}

async function uninstall(options: Options, context: InstallContext): Promise<CommandResult> {
  const { home } = options;
  const removed: string[] = [];
  const remove = async (path: string) => {
    if (kind(path) === 'missing') return;
    await rm(path, { recursive: true, force: true });
    removed.push(path);
  };
  const manifest = join(options.hostDir, `${NATIVE_HOST_NAME}.json`);
  if (existsSync(manifest) && JSON.parse(readFileSync(manifest, 'utf8')).name === NATIVE_HOST_NAME) await remove(manifest);
  if (existsSync(home)) {
    const release = await acquireUpdateLock(home);
    try {
      await remove(join(home, 'current'));
      for (const folder of EXTENSION_FOLDERS) {
        if (existsSync(join(home, folder, 'release.json'))) await remove(join(home, folder));
      }
      if (existsSync(join(home, 'versions', MANAGED_MARKER))) await remove(join(home, 'versions'));
      for (const name of ['bin', 'run', 'token', 'update.json']) await remove(join(home, name));
    } finally {
      await release();
    }
    await remove(join(home, 'update.lock'));
  }
  const mcp = join(context.checkout, '.mcp.json');
  if (options.mcpConfig && existsSync(mcp)) {
    try {
      const config = JSON.parse(readFileSync(mcp, 'utf8')) as { mcpServers?: Record<string, unknown> };
      if (config.mcpServers && MCP_SERVER_NAME in config.mcpServers) {
        delete config.mcpServers[MCP_SERVER_NAME];
        if (Object.keys(config.mcpServers).length === 0 && Object.keys(config).length === 1) await remove(mcp);
        else await writeFile(mcp, JSON.stringify(config, null, 2) + '\n');
      }
    } catch {
      // A file that is not ours to parse is left alone.
    }
  }
  const kept = ['logs', 'reports', 'recordings', 'captures', 'isolated', 'settings.json'].filter((name) => existsSync(join(home, name)));
  return {
    exitCode: 0,
    stdout: [`Removed ${removed.length} item${removed.length === 1 ? '' : 's'} made by the installer.`,
      ...removed.map((path) => `  ${path}`),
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
