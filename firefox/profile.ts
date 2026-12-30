import { accessSync, closeSync, constants, openSync, readdirSync, readFileSync, readlinkSync, readSync, realpathSync, statSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';

export const PROFILE_FOLDER = 'firefox-profile';
export const MIN_FIREFOX = 162;

export const SIGN_IN_OPEN = 'The browser-pact profile is open in a Firefox window that Agents cannot use, such as the sign-in window. '
  + 'Ask the Person to close that window, then try again.';
export const LOST_FIREFOX = 'Firefox is still running with the browser-pact profile, and browser-pact has no connection to it. '
  + 'Close and restart Firefox.';

/** The Firefox to use: BROWSER_PACT_FIREFOX, then firefoxPath in settings.json, then the usual places. */
export function findFirefox(home: string, env: NodeJS.ProcessEnv): string {
  const override = env.BROWSER_PACT_FIREFOX;
  if (override) return resolve(override);
  let setting: unknown;
  try {
    setting = JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8'))?.firefoxPath;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new Error('Could not read Firefox settings. Check settings.json.');
    }
  }
  if (typeof setting === 'string' && setting) return resolve(setting);
  const candidates = [
    ...(env.PATH ?? '').split(delimiter).filter(Boolean).flatMap((dir) => [join(dir, 'firefox'), join(dir, 'firefox-esr')]),
    '/usr/bin/firefox', '/usr/bin/firefox-esr', '/usr/lib/firefox/firefox', '/usr/lib/firefox-esr/firefox-esr',
    '/usr/local/bin/firefox', '/opt/firefox/firefox', '/snap/bin/firefox',
  ];
  for (const candidate of candidates) {
    try {
      accessSync(candidate, constants.X_OK);
      if (statSync(candidate).isFile()) return resolve(candidate);
    } catch {
      // Try the next installation location.
    }
  }
  throw new Error('Firefox was not found. Set BROWSER_PACT_FIREFOX or firefoxPath in settings.json.');
}

/** Whether this is the Snap package, or the script that starts it, as Ubuntu installs at /usr/bin/firefox. */
export function isSnapFirefox(executable: string) {
  try {
    const real = realpathSync(executable);
    if (real.startsWith('/snap/') || real === '/usr/bin/snap') return true;
    const head = Buffer.alloc(4_096);
    const file = openSync(real, 'r');
    try {
      const text = head.toString('utf8', 0, readSync(file, head));
      return text.startsWith('#!') && text.includes('/snap/bin/firefox');
    } finally {
      closeSync(file);
    }
  } catch {
    return false;
  }
}

/**
 * How a running Firefox has the profile open: under remote control, or as a plain window such as the sign-in window.
 * A running Firefox holds its `.parentlock`; the file itself outlives it. A second Firefox on the same profile would
 * hand its start page to the one that runs, so none is started then.
 */
export function profileUse(profile: string): 'remote' | 'window' | 'other' | undefined {
  // Another user's processes cannot be read, and do not use this profile.
  const read = <T>(work: () => T, otherwise: T) => { try { return work(); } catch { return otherwise; } };
  const lock = read(() => join(realpathSync(profile), '.parentlock'), '');
  if (!lock) return undefined;
  const commands = readdirSync('/proc').filter((pid) => /^\d+$/.test(pid) && Number(pid) !== process.pid
    && read(() => readdirSync(`/proc/${pid}/fd`), []).some((fd) => read(() => readlinkSync(`/proc/${pid}/fd/${fd}`), '') === lock))
    .map((pid) => read(() => readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0'), []));
  if (!commands.length) return undefined;
  if (commands.some((args) => args.includes('--remote-debugging-port'))) return 'remote';
  // A Firefox that was started on a profile names it; what else holds the file cannot be told apart.
  return commands.some((args) => args.includes('--profile') || args.includes('-profile') || args.includes('-P')) ? 'window' : 'other';
}
