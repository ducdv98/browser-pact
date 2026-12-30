import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { chmod, mkdir, open } from 'node:fs/promises';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { PROTOCOL_VERSION } from '../../shared/protocol.ts';
import { installFolders, sha256, tarFixture } from './g5-fixtures.ts';

/** A release that holds an extension for Chrome and one for Firefox. */
export function firefoxArchive(version = '0.0.2') {
  const files = {
    'broker.mjs': Buffer.from('export {};\n'),
    'mcp/server.mjs': Buffer.from('export {};\n'),
    'bin/recover.mjs': Buffer.from('export {};\n'),
    'extension/manifest.json': Buffer.from(JSON.stringify({ manifest_version: 3, version })),
    'extension-firefox/manifest.json': Buffer.from(JSON.stringify({ manifest_version: 3, version })),
  };
  const manifest = {
    name: 'browser-pact', version, protocol: { min: PROTOCOL_VERSION - 1, max: PROTOCOL_VERSION },
    files: Object.fromEntries(Object.entries(files).map(([path, bytes]) => [path, sha256(bytes)])),
  };
  return tarFixture([
    ...Object.entries(files).map(([path, bytes]) => ({ path, bytes })),
    { path: 'manifest.json', bytes: Buffer.from(JSON.stringify(manifest)) },
  ]);
}

/**
 * Stands for Firefox: tells its version, and otherwise records its arguments and holds the profile's lock as Firefox
 * does until it is ended.
 */
export async function fakeFirefoxAt(folder: string, version = '162.0.2') {
  const path = join(folder, 'fake-firefox');
  writeFileSync(path, `#!${process.execPath}
const { openSync, writeFileSync } = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('Mozilla Firefox ${version}'); process.exit(0); }
const profile = args[args.indexOf('--profile') + 1];
openSync(profile + '/.parentlock', 'w');
writeFileSync(${JSON.stringify(join(folder, 'fake-firefox-run.json'))}, JSON.stringify({ pid: process.pid, args }));
setTimeout(() => {}, 30_000);
`);
  await chmod(path, 0o700);
  return path;
}

export async function fakeRun(folder: string) {
  const file = join(folder, 'fake-firefox-run.json');
  for (let attempt = 0; attempt < 200 && !existsSync(file); attempt++) await delay(20);
  return JSON.parse(readFileSync(file, 'utf8')) as { pid: number; args: string[] };
}

/** A process that has the profile open, started with these arguments as Firefox would be. */
export async function holdProfile(t: TestContext, profile: string, args: string[]) {
  await mkdir(profile, { recursive: true });
  const script = `const fs = require('node:fs'); fs.openSync(${JSON.stringify(join(profile, '.parentlock'))}, 'w');
    process.stdout.write('held'); setTimeout(() => {}, 30_000);`;
  const child = spawn(process.execPath, ['-e', script, '--', ...args], { stdio: ['ignore', 'pipe', 'inherit'] });
  const exited = new Promise((done) => child.once('exit', done));
  t.after(async () => { child.kill(); await exited; });
  await new Promise((held) => child.stdout.once('data', held));
}

export async function lockFile(profile: string) {
  await mkdir(profile, { recursive: true });
  return open(join(profile, '.parentlock'), 'w');
}

export function firefoxFolders(t: TestContext) {
  const folders = installFolders(t);
  const manifest = join(folders.userHome, '.mozilla/native-messaging-hosts/dev.browser_pact.broker.json');
  return { ...folders, manifest };
}
