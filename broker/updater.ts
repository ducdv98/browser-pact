import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { downloadReleaseAsset } from './update-download.ts';
import { MANAGED_MARKER, acquireUpdateLock, currentVersion, replaceExtensionFolder, switchCurrent, unpackVersion } from './update-layout.ts';
import { MAX_BAD_FAILURES, VERSION_PATTERN, compareVersions, readUpdateState, writeUpdateState } from './update-state.ts';
import { confirmSwitch, readVersionFiles, rollbackSwitch, startedFile } from './update-switch.ts';
import { verifyRelease } from './update-verify.ts';
import type { ReleasePolicy, SignedEvidence } from './update-verify.ts';
import { writeFile, mkdir } from 'node:fs/promises';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const FIRST_CHECK_MS = 30_000;
const MIN_AGE_MS = 6 * 60 * MINUTE;
const REPLY_TIMEOUT_MS = 5_000;
const RELOAD_DECLINE_WAIT_MS = 300;
const PREPARE_BACKOFF = [5 * MINUTE, 30 * MINUTE];

export interface UpdaterOptions {
  home: string;
  version: string;
  nodeVersion: string;
  now: () => number;
  policy: ReleasePolicy;
  fetch: typeof fetch;
  verifyBundle?: (bundle: Buffer) => Promise<SignedEvidence>;
  log: (message: string) => void;
  startWatchdog: () => Promise<void>;
  rename?: (from: string, to: string) => Promise<void>;
}

export interface UpdaterHost {
  send(message: Record<string, unknown>): boolean;
  extension(): { version: string; layout: 'dev' | 'release' } | undefined;
  busy(): boolean;
  setSwitching(on: boolean): void;
  onNative(handler: (message: Record<string, unknown>) => void): () => void;
}

export interface UpdateStatus {
  state: 'checking' | 'downloading' | 'waiting-for-idle' | 'switching' | 'off' | 'failed' | 'up-to-date';
  reason?: string;
  version?: string;
}

interface GitHubRelease {
  tag_name?: unknown;
  draft?: unknown;
  prerelease?: unknown;
  published_at?: unknown;
  assets?: unknown;
}

const nodeSupportsVerification = (version: string) => {
  const [major, minor] = version.split('.').map(Number);
  return major >= 26 || (major === 24 && minor >= 15);
};

export function createUpdater(options: UpdaterOptions) {
  const { home, now } = options;
  const startedAt = now();
  let host: UpdaterHost | undefined;
  let status: UpdateStatus = { state: 'checking' };
  let announced = '';
  let firstCheckDone = false;
  let staged: string | undefined;
  let nextAttemptAt = 0;
  let refusals = 0;
  let nextId = 0;
  let running: Promise<void> = Promise.resolve();
  const waiting = new Map<number, (value: boolean) => void>();
  const declines: (() => void)[] = [];

  // The new Broker records its start so the previous version's watchdog waits for it.
  const stateAtStart = readUpdateState(home);
  if (stateAtStart.switch?.to === options.version) {
    void mkdir(join(home, 'run'), { recursive: true, mode: 0o700 })
      .then(() => writeFile(startedFile(home, options.version), String(now()), { mode: 0o600 }))
      .catch(() => {});
  }

  function setStatus(next: UpdateStatus, force = false) {
    status = next;
    const text = JSON.stringify(next);
    if (!force && text === announced) return;
    if (host?.send({ t: 'update', ...next })) announced = text;
  }

  function ask(type: 'idle?' | 'prepare') {
    const id = ++nextId;
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => { waiting.delete(id); resolve(false); }, REPLY_TIMEOUT_MS);
      timer.unref();
      waiting.set(id, (value) => { clearTimeout(timer); resolve(value); });
      if (!host?.send({ t: type, id })) { clearTimeout(timer); waiting.delete(id); resolve(false); }
    });
  }

  function onNative(message: Record<string, unknown>) {
    if ((message.t === 'idle' || message.t === 'prepared') && typeof message.id === 'number') {
      const resolve = waiting.get(message.id);
      waiting.delete(message.id);
      resolve?.(message.t === 'idle' ? message.idle === true : message.ok === true);
    } else if (message.t === 'reloadDeclined') {
      for (const decline of declines.splice(0)) decline();
    }
  }

  const settingsOff = () => {
    try {
      return JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8')).autoUpdate === false;
    } catch {
      return false;
    }
  };

  function offer(release: GitHubRelease, highest: string, bad: Record<string, number>) {
    const tag = release.tag_name;
    if (typeof tag !== 'string' || !/^v\d+\.\d+\.\d+$/.test(tag)) return undefined;
    const version = tag.slice(1);
    if (compareVersions(version, options.version) <= 0 || compareVersions(version, highest) < 0) return undefined;
    if (release.draft !== false || release.prerelease !== false) return undefined;
    if ((bad[version] ?? 0) >= MAX_BAD_FAILURES) return undefined;
    const published = typeof release.published_at === 'string' ? Date.parse(release.published_at) : Number.NaN;
    if (!(published <= now() - MIN_AGE_MS)) return undefined;
    const assets = Array.isArray(release.assets) ? release.assets as { name?: unknown; browser_download_url?: unknown }[] : [];
    const find = (name: string) => assets.find((asset) => asset.name === name && typeof asset.browser_download_url === 'string')
      ?.browser_download_url as string | undefined;
    const tarball = find(`browser-pact-${version}.tar.gz`);
    const bundle = find(`browser-pact-${version}.tar.gz.sigstore.json`);
    return tarball && bundle ? { version, tag, tarball, bundle } : undefined;
  }

  async function check() {
    const state = readUpdateState(home);
    state.lastCheckAt = now();
    await writeUpdateState(home, state);
    refusals = 0;
    setStatus({ state: 'checking' });
    try {
      const api = await downloadReleaseAsset(
        `https://api.github.com/repos/${options.policy.repository}/releases/latest`, 'api', { fetch: options.fetch });
      const release = JSON.parse(api.toString('utf8')) as GitHubRelease;
      const found = offer(release, state.highestSeen ?? options.version, state.badVersions);
      if (!found) {
        setStatus({ state: 'up-to-date' });
        return;
      }
      if (!existsSync(join(home, 'versions', found.version, MANAGED_MARKER))) {
        setStatus({ state: 'downloading', version: found.version });
        const tarball = await downloadReleaseAsset(found.tarball, 'tarball', { fetch: options.fetch });
        const bundle = await downloadReleaseAsset(found.bundle, 'bundle', { fetch: options.fetch });
        const { files } = await verifyRelease({
          tarball, bundle, tag: found.tag, policy: options.policy, verifyBundle: options.verifyBundle,
        });
        const release = await acquireUpdateLock(home);
        try {
          await unpackVersion(home, found.version, files, { rename: options.rename });
        } finally {
          await release();
        }
        const latest = readUpdateState(home);
        latest.highestSeen = found.version;
        await writeUpdateState(home, latest);
      }
      staged = found.version;
      nextAttemptAt = 0;
      setStatus({ state: 'waiting-for-idle', version: found.version });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      options.log(`Update check failed: ${reason}`);
      staged = undefined;
      setStatus({ state: 'failed', reason });
    }
  }

  async function switchTo(version: string) {
    const state = readUpdateState(home);
    state.switch = { from: options.version, to: version, switchedAt: now() };
    host!.setSwitching(true);
    setStatus({ state: 'switching', version });
    await writeUpdateState(home, state);
    try {
      await options.startWatchdog();
      const release = await acquireUpdateLock(home);
      try {
        await replaceExtensionFolder(home, version, readVersionFiles(home, version));
        await switchCurrent(home, version);
      } finally {
        await release();
      }
      const declined = new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), RELOAD_DECLINE_WAIT_MS);
        timer.unref();
        declines.push(() => { clearTimeout(timer); resolve(true); });
      });
      host!.send({ t: 'reload', reason: `browser-pact ${version} is installed` });
      if (await declined) throw new Error('The extension declined to reload.');
      staged = undefined;
    } catch (error) {
      options.log(`Update switch failed: ${error instanceof Error ? error.message : String(error)}`);
      await rollbackSwitch(home).catch((rollback: unknown) => options.log(`Rollback failed: ${String(rollback)}`));
      host!.setSwitching(false);
      host!.send({ t: 'unreserve' });
      staged = undefined;
      setStatus({ state: 'failed', reason: 'The new version did not start; the previous version was restored.' });
    }
  }

  async function attemptSwitch() {
    const version = staged!;
    const handInstalled = (await currentVersion(home)) !== options.version || (() => {
      try {
        return JSON.parse(readFileSync(join(home, 'extension/release.json'), 'utf8')).version !== options.version;
      } catch {
        return true;
      }
    })();
    if (handInstalled) {
      staged = undefined;
      setStatus({ state: 'up-to-date' });
      return;
    }
    if (now() < nextAttemptAt) return;
    if (host!.busy() || !(await ask('idle?'))) {
      nextAttemptAt = now() + MINUTE;
      return;
    }
    if (!(await ask('prepare'))) {
      refusals += 1;
      const next = PREPARE_BACKOFF[refusals - 1];
      nextAttemptAt = next === undefined ? readUpdateState(home).lastCheckAt + DAY : now() + next;
      return;
    }
    await switchTo(version);
  }

  async function run() {
    const extension = host?.extension();
    if (!host || !extension) return;
    const reason = extension.layout !== 'release' ? 'Updates apply only to an installed release; this is a development layout.'
      : !nodeSupportsVerification(options.nodeVersion)
        ? `Node ${options.nodeVersion} cannot verify Sigstore signatures; use Node 24.15 or later.`
        : settingsOff() ? 'Disabled in settings (autoUpdate is false).' : undefined;
    if (reason) {
      setStatus({ state: 'off', reason });
      return;
    }
    const state = readUpdateState(home);
    if (state.switch) {
      if (state.switch.to === options.version && extension.version === options.version) {
        await confirmSwitch(home);
        host.setSwitching(false);
        setStatus({ state: 'up-to-date' });
      }
      return;
    }
    const due = firstCheckDone ? state.lastCheckAt + DAY : startedAt + FIRST_CHECK_MS;
    if (now() >= due) {
      firstCheckDone = true;
      await check();
    }
    if (staged) await attemptSwitch();
  }

  return {
    attach(next: UpdaterHost) {
      host = next;
      return next.onNative(onNative);
    },
    extensionReady() {
      if (status.state !== 'checking' || announced) setStatus(status, true);
    },
    status: () => status,
    tick() {
      running = running.then(run).catch((error: unknown) => options.log(`Updater error: ${String(error)}`));
      return running;
    },
  };
}
