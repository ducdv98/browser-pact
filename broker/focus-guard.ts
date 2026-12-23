import { execFile } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const SCHEMA = 'org.gnome.desktop.wm.preferences';
const KEY = 'focus-new-windows';
const MAX_LEASE_MS = 3_000;
const WAIT_MS = 1_500;
const SHUTDOWN_MS = 800;

export interface FocusGuardOptions {
  home: string;
  platform: string;
  env: NodeJS.ProcessEnv;
  enabled: boolean;
  now: () => number;
  run: (command: string, args: string[]) => Promise<string>;
}

export const runCommand = (command: string, args: string[]) => new Promise<string>((resolve, reject) => {
  execFile(command, args, { timeout: 2_000 }, (error, stdout) => error ? reject(error) : resolve(stdout));
});

const unquote = (output: string) => output.trim().replace(/^'(.*)'$/, '$1');

// Lets a Space window open without taking the Person's focus on GNOME Wayland. The only command
// ever run is gsettings with fixed arguments; nothing from a request reaches the command line.
export function createFocusGuard(options: FocusGuardOptions) {
  const record = join(options.home, 'run/focus-guard.json');
  const onGnome = options.platform === 'linux' && /GNOME/i.test(options.env.XDG_CURRENT_DESKTOP ?? '');
  const available = options.enabled && onGnome && options.env.XDG_SESSION_TYPE === 'wayland';
  const read = async () => unquote(await options.run('gsettings', ['get', SCHEMA, KEY]));
  const write = (value: string) => options.run('gsettings', ['set', SCHEMA, KEY, value]);

  let lease: { id: number; original?: string; timer: ReturnType<typeof setTimeout> } | undefined;
  let ending: Promise<void> | undefined;
  let acquiring = false;
  const waiters = new Set<() => void>();
  const wakeAll = () => { for (const wake of [...waiters]) wake(); };

  /** The value that a change which was never undone replaced. */
  function recorded() {
    try {
      const { original } = JSON.parse(readFileSync(record, 'utf8')) as { original?: unknown };
      return typeof original === 'string' ? original : undefined;
    } catch {
      return undefined;
    }
  }

  // Restores the Person's value only while the setting is still `strict`.
  async function restore(original: string | undefined) {
    // The record stays when the write fails, so the next lease or Broker start repairs it.
    if (original !== undefined && await read() === 'strict') await write(original);
    rmSync(record, { force: true });
  }

  function end(): Promise<void> {
    const current = lease;
    if (!current) return ending ?? Promise.resolve();
    clearTimeout(current.timer);
    lease = undefined;
    ending = restore(current.original).catch(() => {}).finally(() => {
      ending = undefined;
      wakeAll();
    });
    return ending;
  }

  async function acquire(id: number, ms: number) {
    let original: string | undefined = await read();
    if (original === 'strict') {
      original = recorded();
    } else {
      writeFileSync(record, JSON.stringify({ original }), { mode: 0o600 });
      try {
        await write('strict');
      } catch (error) {
        // The command can fail after the setting has changed.
        await restore(original);
        throw error;
      }
    }
    lease = { id, original, timer: setTimeout(() => void end(), Math.min(ms, MAX_LEASE_MS)) };
    return true;
  }

  return {
    available,
    async quiet(request: { id: number; ms: number; expires?: number }) {
      if (!available) return false;
      if (request.expires !== undefined && request.expires <= options.now()) return false;
      if (!(request.ms > 0)) return false;
      const deadline = options.now() + WAIT_MS;
      // Several requests can wait, and only one of them gets the next turn.
      while (lease || ending || acquiring) {
        const woke = await new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => { waiters.delete(wake); resolve(false); }, deadline - options.now());
          const wake = () => { clearTimeout(timer); waiters.delete(wake); resolve(true); };
          waiters.add(wake);
        });
        if (!woke) return false;
      }
      acquiring = true;
      try {
        return await acquire(request.id, request.ms);
      } catch {
        return false;
      } finally {
        acquiring = false;
        if (!lease) wakeAll();
      }
    },
    async release(id: number) {
      if (lease?.id === id) await end();
    },
    // Undoes a change a crashed Broker left behind, also when the guard has been turned off since then.
    async repair() {
      if (onGnome) await restore(recorded()).catch(() => {});
    },
    async close() {
      const finished = end();
      await Promise.race([finished, new Promise<void>((resolve) => setTimeout(resolve, SHUTDOWN_MS))]);
    },
  };
}
export type FocusGuard = ReturnType<typeof createFocusGuard>;
