import assert from 'node:assert/strict';
import { open, readFile, readlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { EXTENSION_ID, NATIVE_HOST_NAME, STATE_FOLDER_ENV } from '../../shared/identity.ts';
import { PROTOCOL_VERSION } from '../../shared/protocol.ts';
import { releaseDirectory } from '../unit/g5-fixtures.ts';
import { ChromePipe } from './chrome-pipe.ts';
import { makeEnvironment } from './harness.ts';

const buildModule = '../../scripts/build-release.ts';
const smokeModule = '../../scripts/smoke-release.ts';
const versionModule = '../../shared/version.ts';

test('a built release installs in a throwaway profile and its real extension reports release ready', async (t) => {
  const { buildRelease }: {
    buildRelease(options: { outputDir: string; tag: string }): Promise<{ tarballPath: string }>;
  } = await import(buildModule);
  const { smokeRelease }: {
    smokeRelease(options: {
      archive: string; directory: string; profile: string; hostDir: string; home: string;
      env: NodeJS.ProcessEnv; browserExecutable: string; headless: boolean; timeoutMs: number;
      launchBrowser(args: string[], env: NodeJS.ProcessEnv): Promise<ChromePipe>;
    }): Promise<{
      extensionId: string; ready: { t: string; layout: string; extensionVersion: string; protocol: number };
    }>;
  } = await import(smokeModule);
  const { VERSION }: { VERSION: string } = await import(versionModule);
  const { tarballPath } = await buildRelease({ outputDir: releaseDirectory(t), tag: `v${VERSION}` });
  const directory = releaseDirectory(t);
  const { profile, hostDir, env } = await makeEnvironment(directory);
  const home = env[STATE_FOLDER_ENV]!;
  const browser = process.env.E2E_CHROME_BIN ?? (process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');
  const browserExecutable = browser.includes('/') ? resolve(browser) : browser;
  const result = await smokeRelease({
    archive: tarballPath, directory, profile, hostDir, home, env, browserExecutable, headless: true,
    timeoutMs: Number(process.env.E2E_CHROME_START_TIMEOUT_MS ?? 30_000),
    async launchBrowser(args, browserEnv) {
      const log = await open(join(directory, 'chrome.log'), 'a');
      const display = process.env.E2E_OZONE_PLATFORM;
      const suppliedArgs = [
        ...args,
        ...(process.env.E2E_CHROME_NO_SANDBOX === '1' ? ['--no-sandbox'] : []),
        ...(display ? [`--ozone-platform=${display}`] : []),
      ];
      try {
        return new ChromePipe(browserExecutable, suppliedArgs, {
          ...browserEnv, ...(display === 'wayland' ? { DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS } : {}),
        }, directory, log.fd);
      } finally {
        await log.close();
      }
    },
  });
  assert.equal(result.extensionId, EXTENSION_ID);
  assert.deepEqual(result.ready, { t: 'ready', layout: 'release', extensionVersion: VERSION, protocol: PROTOCOL_VERSION });
  assert.equal(await readlink(join(home, 'current')), `versions/${VERSION}`);
  const registration = JSON.parse(await readFile(join(hostDir, `${NATIVE_HOST_NAME}.json`), 'utf8'));
  assert.equal(registration.path, join(home, 'bin/browser-pact-broker'));
  assert.deepEqual(registration.allowed_origins, [`chrome-extension://${EXTENSION_ID}/`]);
});
