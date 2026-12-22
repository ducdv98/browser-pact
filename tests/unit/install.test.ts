import assert from 'node:assert/strict';
import {
  existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { TestContext } from 'node:test';
import { EXTENSION_ID, NATIVE_HOST_NAME } from '../../shared/identity.ts';
import { installFolders, releaseArchive } from './g5-fixtures.ts';
import type { CommandResult } from './g5-fixtures.ts';

type Browser = 'chrome' | 'brave' | 'edge' | 'chromium';
type Platform = 'linux' | 'darwin';
type Context = {
  platform: Platform; userHome: string; env: NodeJS.ProcessEnv; checkout: string; releaseArchive: Buffer;
};
const installModule = '../../broker/install.ts';
const loadInstaller = async (): Promise<{
  runInstall(argv: string[], context: Context): Promise<CommandResult>;
  nativeHostDirectory(options: {
    browser: Browser; platform: Platform; userHome: string; env: NodeJS.ProcessEnv;
  }): string;
}> => import(installModule);

async function fixture(t: TestContext) {
  const { runInstall } = await loadInstaller();
  const paths = installFolders(t);
  const { home, hostDir, checkout, userHome } = paths;
  const context: Context = {
    checkout, userHome, platform: 'linux', env: { XDG_CONFIG_HOME: join(userHome, 'config') },
    releaseArchive: releaseArchive(),
  };
  return {
    ...paths, context,
    run: (...args: string[]) => runInstall(['--home', home, '--host-dir', hostDir, ...args], context),
    manifest: join(hostDir, `${NATIVE_HOST_NAME}.json`),
  };
}

test('installs a private release layout and prints the manual setup commands', async (t) => {
  const { run, home, manifest, checkout, userHome } = await fixture(t);
  const result = await run('--browser', 'brave');
  assert.equal(result.exitCode, 0, result.stderr);
  const launcher = join(home, 'bin/browser-pact-broker');
  assert.deepEqual(JSON.parse(readFileSync(manifest, 'utf8')), {
    name: NATIVE_HOST_NAME, description: 'browser-pact broker', path: launcher, type: 'stdio',
    allowed_origins: [`chrome-extension://${EXTENSION_ID}/`],
  });
  assert.deepEqual(readdirSync(userHome), []);
  for (const dir of ['', 'run', 'versions', 'versions/0.0.2', 'extension', 'bin', 'logs', 'reports', 'recordings', 'captures']) {
    assert.equal(lstatSync(join(home, dir)).mode & 0o777, 0o700, dir);
  }
  for (const file of ['token', 'versions/.browser-pact-managed', 'versions/0.0.2/.browser-pact-managed',
    'extension/release.json', 'bin/recover.mjs', 'settings.json', 'update.json']) {
    assert.equal(lstatSync(join(home, file)).mode & 0o777, 0o600, file);
  }
  assert.equal(lstatSync(launcher).mode & 0o777, 0o700);
  assert.match(readFileSync(join(home, 'token'), 'utf8').trim(), /^[a-f0-9]{64}$/i);
  assert.equal(readlinkSync(join(home, 'current')), 'versions/0.0.2');
  const script = readFileSync(launcher, 'utf8');
  assert.match(script, /^#!\/bin\/sh/);
  assert.match(script, /BROWSER_PACT_HOME=/);
  assert.ok(script.indexOf('bin/recover.mjs') >= 0);
  assert.ok(script.indexOf('bin/recover.mjs') < script.indexOf('current/broker.mjs'));
  assert.match(script, /exec .*node .*current\/broker\.mjs.*2>>.*logs\/broker\.stderr/);
  const config = JSON.parse(readFileSync(join(checkout, '.mcp.json'), 'utf8')).mcpServers['browser-pact'];
  assert.match(config.command, /(?:^|\/)node$/);
  assert.deepEqual(config.args, [join(home, 'current/mcp/server.mjs')]);
  assert.equal(config.env.BROWSER_PACT_HOME, home);
  assert.match(result.stdout, /Developer mode[\s\S]+Load unpacked/i);
  assert.ok(result.stdout.includes(join(home, 'extension')));
  assert.match(result.stdout, /claude mcp add --scope user browser-pact --/);
  assert.ok(result.stdout.includes(join(home, 'current/mcp/server.mjs')));
});

test('a repeated install preserves the token and switches the stable paths to the new release', async (t) => {
  const { run, home, context } = await fixture(t);
  assert.equal((await run()).exitCode, 0);
  const token = readFileSync(join(home, 'token'));
  context.releaseArchive = releaseArchive('0.0.3');
  const result = await run();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(readFileSync(join(home, 'token')), token);
  assert.equal(readlinkSync(join(home, 'current')), 'versions/0.0.3');
  assert.equal(JSON.parse(readFileSync(join(home, 'extension/manifest.json'), 'utf8')).version, '0.0.3');
  assert.equal((await run()).exitCode, 0);
});

for (const [path, marker] of [
  ['versions', undefined], ['versions/0.0.2', 'versions/.browser-pact-managed'],
  ['extension', undefined], ['current', undefined],
] as const) {
  test(`refuses unmanaged ${path} before writing registration, config or state`, async (t) => {
    const { run, home, hostDir, checkout } = await fixture(t);
    const target = join(home, path);
    mkdirSync(target, { recursive: true });
    if (marker) writeFileSync(join(home, marker), '');
    writeFileSync(join(target, 'keep.txt'), 'belongs to the Person');
    const before = readdirSync(home, { recursive: true }).sort();
    const result = await run();
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /managed|symlink|release\.json|refus/i);
    assert.deepEqual(readdirSync(home, { recursive: true }).sort(), before);
    assert.equal(readFileSync(join(target, 'keep.txt'), 'utf8'), 'belongs to the Person');
    assert.equal(existsSync(hostDir), false);
    assert.deepEqual(readdirSync(checkout), []);
  });
}

test('refuses conflicting registration targets before touching either one', async (t) => {
  const { run, home, hostDir, directory } = await fixture(t);
  const profile = join(directory, 'profile');
  const result = await run('--user-data-dir', profile);
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /host-dir.*user-data-dir|user-data-dir.*host-dir/);
  for (const path of [home, hostDir, profile]) assert.equal(existsSync(path), false);
});

test('uses the native host folder for each browser and platform', async (t) => {
  const { nativeHostDirectory } = await loadInstaller();
  const { userHome } = installFolders(t);
  const linux = {
    chrome: 'google-chrome', brave: 'BraveSoftware/Brave-Browser', edge: 'microsoft-edge', chromium: 'chromium',
  } as const;
  const mac = { chrome: 'Google/Chrome', brave: 'Google/Chrome', edge: 'Microsoft Edge', chromium: 'Chromium' };
  for (const browser of Object.keys(linux) as Browser[]) {
    const lookup = (platform: Platform, env: NodeJS.ProcessEnv) => nativeHostDirectory({ browser, platform, env, userHome });
    assert.equal(lookup('linux', {}), join(userHome, '.config', linux[browser], 'NativeMessagingHosts'));
    const custom = join(userHome, 'xdg');
    assert.equal(lookup('linux', { XDG_CONFIG_HOME: custom }), join(custom, linux[browser], 'NativeMessagingHosts'));
    assert.equal(lookup('darwin', {}), join(userHome, 'Library/Application Support', mac[browser], 'NativeMessagingHosts'));
  }
});

test('a dev install bundles the Broker and points MCP and Load unpacked at the checkout', async (t) => {
  const { run, home, checkout } = await fixture(t);
  for (const folder of ['broker', 'mcp', 'dist/extension']) mkdirSync(join(checkout, folder), { recursive: true });
  writeFileSync(join(checkout, 'broker/broker.ts'), 'console.log("fixture Broker");');
  writeFileSync(join(checkout, 'mcp/server.ts'), 'console.log("fixture MCP");');
  writeFileSync(join(checkout, 'dist/extension/manifest.json'), '{"name":"browser-pact","version":"0.0.2","manifest_version":3}');
  const result = await run('--dev');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(readFileSync(join(home, 'bin/broker.mjs'), 'utf8'), /fixture Broker/);
  assert.match(readFileSync(join(home, 'bin/browser-pact-broker'), 'utf8'), /bin\/broker\.mjs/);
  assert.ok(result.stdout.includes(join(checkout, 'dist/extension')));
  const config = JSON.parse(readFileSync(join(checkout, '.mcp.json'), 'utf8'));
  assert.deepEqual(config.mcpServers['browser-pact'].args, [join(checkout, 'mcp/server.ts')]);
  assert.equal(existsSync(join(home, 'current')), false);
});

test('uninstall removes managed files and keeps other native hosts and profile files', async (t) => {
  const { run, home, checkout, hostDir, manifest, userHome } = await fixture(t);
  assert.equal((await run()).exitCode, 0);
  const otherHost = join(hostDir, 'other.json');
  const profile = join(userHome, 'Preferences');
  writeFileSync(otherHost, '{}');
  writeFileSync(profile, '{"profile":"preserve"}');
  const result = await run('--uninstall');
  assert.equal(result.exitCode, 0, result.stderr);
  for (const path of [manifest, join(home, 'current'), join(home, 'token'), join(checkout, '.mcp.json')]) {
    assert.equal(existsSync(path), false, path);
  }
  assert.equal(readFileSync(otherHost, 'utf8'), '{}');
  assert.equal(readFileSync(profile, 'utf8'), '{"profile":"preserve"}');
});

test('installing again and uninstalling keep the isolated profiles and say so', async (t) => {
  const { run, home } = await fixture(t);
  assert.equal((await run()).exitCode, 0);
  const cookies = join(home, 'isolated/demo/profile/Cookies');
  mkdirSync(join(home, 'isolated/demo/profile'), { recursive: true });
  writeFileSync(cookies, 'signed in');
  assert.equal((await run()).exitCode, 0);
  assert.equal(readFileSync(cookies, 'utf8'), 'signed in');
  const result = await run('--uninstall');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(readFileSync(cookies, 'utf8'), 'signed in');
  assert.match(result.stdout, /Kept your data in .*isolated/);
});

test('warns when several browsers share the Broker and when Chromium is a Snap', async (t) => {
  const { run, context, home } = await fixture(t);
  const { runInstall } = await loadInstaller();
  const config = context.env.XDG_CONFIG_HOME!;
  const chrome = join(config, 'google-chrome/NativeMessagingHosts');
  mkdirSync(chrome, { recursive: true });
  assert.equal((await runInstall(['--home', home, '--browser', 'chrome'], context)).exitCode, 0);
  const brave = await runInstall(['--home', home, '--browser', 'brave'], context);
  assert.equal(brave.exitCode, 0, brave.stderr);
  assert.match(brave.stdout + brave.stderr, /first.*socket|first.*serves/i);
  context.env.CHROMIUM_PATH = '/snap/bin/chromium';
  const chromium = await runInstall(['--home', home, '--browser', 'chromium'], context);
  assert.equal(chromium.exitCode, 0, chromium.stderr);
  assert.match(chromium.stdout + chromium.stderr, /snap.*native messaging/i);
  assert.equal((await run('--browser', 'brave')).exitCode, 0);
});

test('does not switch or register while another operation holds the update lock', async (t) => {
  const { run, home, manifest, context } = await fixture(t);
  const layoutModule = '../../broker/update-layout.ts';
  const { acquireUpdateLock }: {
    acquireUpdateLock(home: string): Promise<() => Promise<void>>;
  } = await import(layoutModule);
  assert.equal((await run()).exitCode, 0);
  const previousRegistration = readFileSync(manifest);
  context.releaseArchive = releaseArchive('0.0.3');
  const release = await acquireUpdateLock(home);
  const install = run();
  // The installer may wait for the lock or report that it is busy.
  try {
    const result = await Promise.race([install, delay(50, null)]);
    if (result) {
      assert.notEqual(result.exitCode, 0);
      assert.match(result.stderr, /lock|busy|update.*progress/i);
    }
    assert.equal(readlinkSync(join(home, 'current')), 'versions/0.0.2');
    assert.deepEqual(readFileSync(manifest), previousRegistration);
  } finally {
    await release();
    await install;
  }
  assert.equal((await run()).exitCode, 0);
  assert.equal(readlinkSync(join(home, 'current')), 'versions/0.0.3');
});
