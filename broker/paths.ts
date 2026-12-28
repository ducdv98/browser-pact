import { randomBytes } from 'node:crypto';
import {
  chmodSync, closeSync, constants, fchmodSync, fstatSync, linkSync, lstatSync,
  mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, renameSync,
  rmSync, rmdirSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { createConnection } from 'node:net';
import type { Server } from 'node:net';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { resolveStateFolder } from '../shared/identity.ts';

function isErrno(error: unknown, ...codes: string[]): boolean {
  return error instanceof Error && codes.includes((error as NodeJS.ErrnoException).code ?? '');
}

function privateDirectory(path: string) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  if (!lstatSync(path).isDirectory()) throw new Error('Expected a Broker directory.');
  chmodSync(path, 0o700);
}

export function brokerPaths(home = resolveStateFolder(homedir(), process.env), socket = 'broker.sock') {
  const run = join(home, 'run');
  privateDirectory(home);
  privateDirectory(run);
  return { home, run, socket: join(run, socket) };
}

export function loadToken(home: string): string {
  const path = join(home, 'token');
  const openToken = () => openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let fd: number;
  try {
    fd = openToken();
  } catch (error) {
    if (!isErrno(error, 'ENOENT')) throw error;
    const temporary = mkdtempSync(join(home, '.token-'));
    try {
      const candidate = join(temporary, 'token');
      writeFileSync(candidate, randomBytes(32).toString('hex') + '\n', { mode: 0o600 });
      try {
        linkSync(candidate, path);
      } catch (error) {
        if (!isErrno(error, 'EEXIST')) throw error;
      }
    } finally {
      rmSync(temporary, { recursive: true });
    }
    fd = openToken();
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error('Expected a Broker token file.');
    if ((stat.mode & 0o777) !== 0o600) fchmodSync(fd, 0o600);
    const token = readFileSync(fd, 'utf8').trim();
    if (!/^[0-9a-fA-F]{64}$/.test(token)) throw new Error('Invalid Broker token file.');
    return token;
  } finally {
    closeSync(fd);
  }
}

function tryListen(server: Server, path: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => {
      server.off('listening', onListening);
      if (isErrno(error, 'EADDRINUSE')) resolve(false);
      else reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve(true);
    };
    server.once('error', onError);
    try {
      server.listen(path, onListening);
    } catch (error) {
      server.off('error', onError);
      reject(error);
    }
  });
}

function socketAnswers(path: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const probe = createConnection(path);
    probe.once('connect', () => {
      probe.destroy();
      resolve(true);
    });
    probe.once('error', (error) => {
      if (isErrno(error, 'ECONNREFUSED', 'ENOENT')) resolve(false);
      else reject(error);
    });
    probe.setTimeout(1_000, () => {
      // The probe could not establish that the socket is stale.
      probe.destroy();
      resolve(true);
    });
  });
}

function removeProcessLock(lock: string, owner: string) {
  try {
    unlinkSync(join(lock, owner));
  } catch (error) {
    if (!isErrno(error, 'ENOENT')) throw error;
  }
  try {
    rmdirSync(lock);
  } catch (error) {
    if (!isErrno(error, 'ENOENT', 'ENOTEMPTY', 'EEXIST')) throw error;
  }
}

type ProcessLock = { ownerPath: string; unlock: () => void };

export function lockProcess(run: string, name: string, signal: AbortSignal): Promise<ProcessLock>;
export function lockProcess<T>(
  run: string, name: string, signal: AbortSignal, joinOwner: (ownerPath: string, pid: number) => T | undefined,
): Promise<ProcessLock | { joined: T }>;
export async function lockProcess<T>(
  run: string, name: string, signal: AbortSignal, joinOwner?: (ownerPath: string, pid: number) => T | undefined,
): Promise<ProcessLock | { joined: T }> {
  const lock = join(run, name);
  const candidate = mkdtempSync(join(run, `${process.pid}-`));
  const owner = basename(candidate);
  try {
    writeFileSync(join(candidate, owner), '');
    for (;;) {
      signal.throwIfAborted();
      try {
        // An atomic rename publishes the owner and cannot replace a nonempty lock.
        renameSync(candidate, lock);
        return { ownerPath: join(lock, owner), unlock: () => removeProcessLock(lock, owner) };
      } catch (error) {
        if (!isErrno(error, 'ENOTEMPTY', 'EEXIST')) throw error;
      }
      let holder: string | undefined;
      try {
        [holder] = readdirSync(lock);
      } catch (error) {
        if (!isErrno(error, 'ENOENT')) throw error;
      }
      if (!holder) continue;
      const pid = Number(holder.split('-')[0]);
      if (!Number.isSafeInteger(pid) || pid < 1) throw new Error('Invalid process lock.');
      try {
        process.kill(pid, 0);
      } catch (error) {
        if (!isErrno(error, 'ESRCH')) throw error;
        removeProcessLock(lock, holder);
        continue;
      }
      const joined = joinOwner?.(join(lock, holder), pid);
      if (joined !== undefined) return { joined };
      await delay(10, undefined, { signal });
    }
  } finally {
    rmSync(candidate, { recursive: true, force: true });
  }
}

export async function listenPrivately(
  server: Server,
  paths: ReturnType<typeof brokerPaths>,
  signal: AbortSignal,
): Promise<boolean> {
  const { run, socket: path } = paths;
  if (!await tryListen(server, path)) {
    if (await socketAnswers(path)) return false;
    const { unlock } = await lockProcess(run, '.socket-recovery', signal);
    try {
      const socket = lstatSync(path, { throwIfNoEntry: false });
      if (socket) {
        if (!socket.isSocket()) throw new Error('Broker socket path is not a socket.');
        if (await socketAnswers(path)) return false;
        const current = lstatSync(path, { throwIfNoEntry: false });
        if (current && (current.ino !== socket.ino || current.dev !== socket.dev)) return false;
        if (current) unlinkSync(path);
      }
      if (!await tryListen(server, path)) return false;
    } finally {
      unlock();
    }
  }
  chmodSync(path, 0o600);
  return true;
}
