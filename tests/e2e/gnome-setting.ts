/** The Person's own GNOME setting for new windows: read, lent to a test browser and always given back. */
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Writable } from 'node:stream';
import { shellQuote } from '../../broker/install.ts';

const setting = ['org.gnome.desktop.wm.preferences', 'focus-new-windows'];
/** What gsettings needs to find the settings of this session. The harness gives its browser other folders. */
const sessionNames = [
  'HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_DIRS', 'XDG_RUNTIME_DIR',
  'DBUS_SESSION_BUS_ADDRESS', 'DCONF_PROFILE', 'GSETTINGS_BACKEND', 'GSETTINGS_SCHEMA_DIR',
];

function output(command: string, args: string[], env: NodeJS.ProcessEnv) {
  try {
    return execFileSync(command, args, { env, encoding: 'utf8', timeout: 5_000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return undefined;
  }
}

const findCommand = (name: string, env: NodeJS.ProcessEnv) => output('/bin/sh', ['-c', 'command -v "$1"', 'sh', name], env);

/** Why this is not a GNOME Wayland session that the script can use; undefined when it is one. Changes nothing. */
export function gnomeSessionProblem(env = process.env, platform: string = process.platform) {
  const here = 'This script needs a terminal in a real GNOME Wayland session.';
  if (platform !== 'linux') return `${here} This is not Linux.`;
  if (env.XDG_SESSION_TYPE !== 'wayland' || !env.WAYLAND_DISPLAY) {
    return `${here} The session type here is ${env.XDG_SESSION_TYPE || 'unknown'}. Log out, choose GNOME or Ubuntu on Wayland `
      + 'at the login screen, and open a terminal on that desktop, not over SSH.';
  }
  if (!/GNOME/i.test(env.XDG_CURRENT_DESKTOP ?? '')) return `${here} The desktop here is ${env.XDG_CURRENT_DESKTOP || 'unknown'}.`;
  if (!findCommand('gsettings', env) || !findCommand('gdbus', env)) {
    return 'The commands gsettings and gdbus are missing. On Ubuntu: sudo apt install libglib2.0-bin';
  }
  const shell = output('gdbus', ['call', '--session', '--dest', 'org.freedesktop.DBus', '--object-path', '/org/freedesktop/DBus',
    '--method', 'org.freedesktop.DBus.NameHasOwner', 'org.gnome.Shell'], env);
  if (env.GSETTINGS_BACKEND || !shell?.includes('true')) {
    return `${here} GNOME Shell does not run here, or the settings are not those of the desktop, as in a test session.`;
  }
  if (!output('gsettings', ['get', ...setting], env)) return `The setting ${setting.join(' ')} cannot be read.`;
  const chrome = env.E2E_CHROME_BIN ?? 'google-chrome';
  if (!findCommand(chrome, env)) return `${chrome} is missing. Install Google Chrome, or name a browser in E2E_CHROME_BIN.`;
}

/**
 * Lets a test browser change the setting. Its Broker finds a gsettings command that works on the settings of this
 * session and writes down each call. A process of its own puts the setting back when this one ends, however it ends.
 */
export function lendSetting() {
  const env = { ...process.env };
  const gsettings = findCommand('gsettings', env);
  if (!gsettings) throw new Error('gsettings is missing');
  const read = () => execFileSync(gsettings, ['get', ...setting], { env, encoding: 'utf8', timeout: 5_000 }).trim();
  const original = read();
  const byHand = `gsettings set ${setting.join(' ')} ${original.replaceAll("'", '')}`;

  const folder = mkdtempSync('/tmp/bp-gnome-');
  const log = join(folder, 'calls');
  writeFileSync(log, '');
  writeFileSync(join(folder, 'gsettings'), [
    '#!/bin/sh',
    ...sessionNames.map((name) => env[name] === undefined ? `unset ${name}` : `export ${name}=${shellQuote(env[name])}`),
    `${shellQuote(gsettings)} "$@"`,
    'status=$?',
    `printf '%s\\n' "$*" >> ${shellQuote(log)}`,
    'exit $status',
    '',
  ].join('\n'), { mode: 0o700 });

  // It reads until this process writes "done" or ends. In a session of its own, no Ctrl+C or closed terminal reaches it.
  // After a kill the test browser may need some seconds to end, and could still change the setting.
  const keeper = spawn('/bin/sh', ['-c', `
    trap '' HUP INT TERM
    read -r how
    tries=20
    while [ "$tries" -gt 0 ]; do
      if [ "$("$1" get "$2" "$3")" = "$4" ]; then
        [ "$how" = done ] && break
      else
        "$1" set "$2" "$3" "$4"
      fi
      tries=$((tries - 1))
      sleep 0.25
    done
    rm -rf "$5"
  `, 'keeper', gsettings, ...setting, original, folder], { env, detached: true, stdio: ['pipe', 'ignore', 'ignore'] });
  keeper.unref();
  (keeper.stdin as Writable & { unref(): void }).unref();
  const ended = once(keeper, 'exit');

  process.env.PATH = `${folder}:${env.PATH}`;
  // The test browser must not find the settings of the Person's programs.
  process.env.XDG_CONFIG_HOME = join(folder, 'config');

  return {
    original, byHand, read,
    /** With strict the guard has nothing to do, so there would be nothing to see. */
    useSmart: () => { execFileSync(gsettings, ['set', ...setting, 'smart'], { env, timeout: 5_000 }); },
    /** The calls of the Broker so far, such as "set SCHEMA KEY strict". */
    calls: () => readFileSync(log, 'utf8').split('\n').filter(Boolean),
    async giveBack() {
      keeper.ref();
      keeper.stdin.end('done\n');
      await ended;
      for (const name of ['PATH', 'XDG_CONFIG_HOME']) {
        if (env[name] === undefined) delete process.env[name];
        else process.env[name] = env[name];
      }
      const now = read();
      if (now !== original) throw new Error(`Your setting is ${now}, not ${original} as before. Put it back with: ${byHand}`);
    },
  };
}
