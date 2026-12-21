import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { EXTENSION_ID, NATIVE_HOST_NAME } from '../../shared/identity.ts';
import { PROTOCOL_VERSION } from '../../shared/protocol.ts';
import { jsonLines, listen } from './broker-wire.ts';
import { installFolders } from './g5-fixtures.ts';
import type { CommandResult } from './g5-fixtures.ts';

interface DoctorContext {
  platform: string;
  nodeVersion: string;
  userHome: string;
  checkout: string;
  env: NodeJS.ProcessEnv;
}
const doctorModule = '../../broker/doctor.ts';

async function fixture(t: TestContext) {
  const { runDoctor }: {
    runDoctor(argv: string[], context: DoctorContext): Promise<CommandResult>;
  } = await import(doctorModule);
  const { home, hostDir, checkout, userHome, directory } = installFolders(t);
  const launcher = join(home, 'bin/browser-pact-broker');
  const tokenPath = join(home, 'token');
  const token = '4e'.repeat(32);
  const browser = join(directory, 'fake-brave');
  const extension = join(home, 'extension');
  for (const folder of [hostDir, join(home, 'bin'), join(home, 'run'), extension]) {
    mkdirSync(folder, { recursive: true });
  }
  symlinkSync(fileURLToPath(new URL('../../node_modules', import.meta.url)), join(checkout, 'node_modules'));
  writeFileSync(browser, '#!/bin/sh\necho "Brave Browser 126.1.0.0"\n', { mode: 0o700 });
  writeFileSync(tokenPath, token + '\n', { mode: 0o600 });
  writeFileSync(launcher, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  writeFileSync(join(hostDir, `${NATIVE_HOST_NAME}.json`), JSON.stringify({
    name: NATIVE_HOST_NAME, path: launcher, type: 'stdio',
    allowed_origins: [`chrome-extension://${EXTENSION_ID}/`],
  }));
  writeFileSync(join(extension, 'manifest.json'), '{"manifest_version":3,"version":"0.0.2"}');
  writeFileSync(join(extension, 'release.json'), '{"version":"0.0.2"}');
  const context: DoctorContext = {
    platform: 'linux', nodeVersion: '24.15.0', userHome, checkout,
    env: { PATH: '/usr/bin:/bin', WAYLAND_DISPLAY: 'wayland-0', BRAVE_PATH: browser },
  };
  let connected = true;
  const queries: unknown[] = [];
  const server = createServer((socket) => {
    const peer = jsonLines(socket);
    void peer.receive('hello').then((hello) => {
      queries.push(hello.token);
      peer.send({
        t: 'welcome', protocol: PROTOCOL_VERSION, brokerVersion: '0.0.2',
        extensionReady: connected, extensionVersion: connected ? '0.0.2' : null,
        browser: 'brave', update: { state: 'off', reason: 'Disabled in settings' },
      });
    }).catch(() => peer.destroy());
  });
  const socketPath = join(home, 'run/broker.sock');
  await listen(server, socketPath);
  server.unref();
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  return {
    context, tokenPath, launcher, browser, extension, checkout, token, queries,
    disconnectExtension() { connected = false; },
    run: () => runDoctor(['--home', home, '--host-dir', hostDir, '--browser', 'brave'], context),
  };
}

test('doctor reports the serving browser, extension version and reason updates are off', async (t) => {
  const { run, token, queries } = await fixture(t);
  const result = await run();
  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /ok.*Wayland/i);
  assert.match(result.stdout, /ok.*Brave.*126/i);
  assert.match(result.stdout, /ok.*extension.*0\.0\.2/i);
  assert.match(result.stdout, /serv.*Brave|Brave.*serv/i);
  assert.match(result.stdout, /updat.*off.*disabled in settings/i);
  assert.ok(queries.includes(token), 'doctor authenticated with the installed token');
  assert.ok(!result.stdout.includes(token), 'doctor did not print the token');
});

const failures: [string, (setup: Awaited<ReturnType<typeof fixture>>) => void, RegExp][] = [
  ['platform', ({ context }) => { context.platform = 'win32'; }, /macOS|Linux/i],
  ['display', ({ context }) => { delete context.env.WAYLAND_DISPLAY; }, /Wayland|X11|Xvfb/i],
  ['Node', ({ context }) => { context.nodeVersion = '23.11.0'; }, /install|upgrade|use.*24/i],
  ['Brave', ({ browser }) => { rmSync(browser); }, /BRAVE_PATH|install Brave/i],
  ['Brave', ({ browser }) => { writeFileSync(browser, '#!/bin/sh\necho "Brave Browser 124.0.0.0"\n'); }, /125|upgrad/i],
  ['dependencies', ({ checkout }) => { rmSync(join(checkout, 'node_modules'), { recursive: true }); }, /npm (?:ci|install)/i],
  ['token', ({ tokenPath }) => { rmSync(tokenPath); }, /install:host|run.*install/i],
  ['token', ({ tokenPath }) => { chmodSync(tokenPath, 0o644); }, /chmod|0600|owner.only/i],
  ['launcher', ({ launcher }) => { rmSync(launcher); }, /install:host|run.*install/i],
  ['extension files', ({ extension }) => { rmSync(extension, { recursive: true }); }, /build|install/i],
  ['extension connected', (setup) => setup.disconnectExtension(), /Load unpacked|load.*extension/i],
];
for (const [check, breakInstall, remedy] of failures) {
  test(`doctor returns a failed ${check} check with a next step (${remedy.source})`, async (t) => {
    const setup = await fixture(t);
    breakInstall(setup);
    const result = await setup.run();
    const report = result.stdout + result.stderr;
    assert.notEqual(result.exitCode, 0, report);
    const line = report.split('\n').find((line) => line.toLowerCase().includes(check.toLowerCase()) && /fail/i.test(line));
    assert.ok(line, report);
    assert.match(line, remedy);
  });
}
