import { mkdir, mkdtemp, open, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { runInstall } from '../broker/install.ts';
import { EXTENSION_ID, STATE_FOLDER_ENV } from '../shared/identity.ts';

interface BrowserHandle {
  send<T>(method: string, params?: object, sessionId?: string, signal?: AbortSignal): Promise<T>;
  stop(): Promise<void>;
}

export interface SmokeOptions<Browser extends BrowserHandle = BrowserHandle> {
  archive: string;
  directory: string;
  profile: string;
  hostDir: string;
  home: string;
  env: NodeJS.ProcessEnv;
  browserExecutable: string;
  headless: boolean;
  timeoutMs: number;
  launchBrowser(args: string[], env: NodeJS.ProcessEnv): Promise<Browser>;
}

const readyLine = /^Extension ready (\{.*\})$/m;

// Installs a release into a throwaway profile, loads its extension and waits for the Broker the
// browser starts to report the extension's `ready` message. The caller stops the browser.
export async function startRelease<Browser extends BrowserHandle>(options: SmokeOptions<Browser>) {
  await mkdir(join(options.directory, 'checkout'), { recursive: true });
  const install = await runInstall(['--home', options.home, '--host-dir', options.hostDir, '--browser', 'chrome'], {
    platform: process.platform === 'darwin' ? 'darwin' : 'linux',
    userHome: options.env.HOME ?? options.directory,
    env: options.env,
    checkout: join(options.directory, 'checkout'),
    releaseArchive: await readFile(options.archive),
  });
  if (install.exitCode !== 0) throw new Error(`Install failed: ${install.stderr}`);
  const signal = AbortSignal.timeout(options.timeoutMs);
  const browser = await options.launchBrowser([
    `--user-data-dir=${options.profile}`, '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
    '--silent-debugger-extension-api', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-brave-update',
    '--password-store=basic', '--use-mock-keychain', '--disable-breakpad', '--disable-dev-shm-usage',
    '--window-size=1280,900', ...options.headless ? ['--headless'] : [], 'about:blank',
  ], options.env);
  try {
    await browser.send('Browser.getVersion', {}, undefined, signal);
    const { id } = await browser.send<{ id: string }>(
      'Extensions.loadUnpacked', { path: join(options.home, 'extension') }, undefined, signal);
    const log = join(options.home, 'logs/broker.stderr');
    for (;;) {
      signal.throwIfAborted();
      const match = (await readFile(log, 'utf8').catch(() => '')).match(readyLine);
      if (match) return { browser, extensionId: id, ready: JSON.parse(match[1]) as { t: string; layout: string; extensionVersion: string; protocol: number } };
      await delay(50, undefined, { signal });
    }
  } catch (error) {
    await browser.stop();
    throw error;
  }
}

export async function smokeRelease(options: SmokeOptions) {
  const { browser, ...result } = await startRelease(options);
  await browser.stop();
  return result;
}

// Command line: smoke-release.mjs <tarball>
export async function smokeReleaseFile(archive: string) {
  const directory = await mkdtemp('/tmp/bp-smoke-');
  try {
    const profile = join(directory, 'profile');
    const hostDir = join(profile, 'NativeMessagingHosts');
    const home = join(directory, 'state');
    const userHome = join(directory, 'home');
    const config = join(directory, 'config');
    await Promise.all([hostDir, userHome, config].map((path) => mkdir(path, { recursive: true })));
    const env = {
      PATH: process.env.PATH ?? '/usr/bin:/bin', DISPLAY: process.env.DISPLAY, WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY,
      XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR, HOME: userHome, XDG_CONFIG_HOME: config, TMPDIR: directory,
      [STATE_FOLDER_ENV]: home,
    };
    const binary = process.env.E2E_CHROME_BIN ?? (process.platform === 'darwin'
      ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');
    const { ChromePipe } = await import('../tests/e2e/chrome-pipe.ts');
    const result = await smokeRelease({
      archive: resolve(archive), directory, profile, hostDir, home, env, browserExecutable: binary,
      headless: process.platform === 'linux' && process.env.E2E_HEADLESS !== '0',
      timeoutMs: Number(process.env.E2E_CHROME_START_TIMEOUT_MS ?? 30_000),
      async launchBrowser(args, browserEnv) {
        const log = await open(join(directory, 'chrome.log'), 'a');
        try {
          return new ChromePipe(binary, [...args, ...process.env.E2E_CHROME_NO_SANDBOX === '1' ? ['--no-sandbox'] : []],
            browserEnv, directory, log.fd);
        } finally {
          await log.close();
        }
      },
    });
    if (result.extensionId !== EXTENSION_ID || result.ready.layout !== 'release') {
      throw new Error(`Unexpected smoke result: ${JSON.stringify(result)}`);
    }
    return result;
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => {});
  }
}
