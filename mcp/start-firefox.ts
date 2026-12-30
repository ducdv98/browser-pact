import { spawn } from 'node:child_process';
import { closeSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import type { Socket } from 'node:net';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { readClientLines } from '../broker/client-io.ts';
import { parseMessage } from '../broker/native-io.ts';
import { brokerPaths, lockProcess } from '../broker/paths.ts';
import { firefoxChildEnv, firefoxUnavailable, HOLDER_SOCKET, STARTUP_TIMEOUT_MS, writeHolder } from '../firefox/holder-wire.ts';
import { resolveStateFolder } from '../shared/identity.ts';
import { ProtocolFailure } from '../shared/protocol-error.ts';

function connect(path: string): Promise<Socket | undefined> {
  return new Promise((connected, reject) => {
    const socket = createConnection(path);
    socket.on('error', (error: NodeJS.ErrnoException) => {
      socket.destroy();
      // ECONNRESET is a holder that stopped listening while the connection was being made, as one that fails to start does.
      if (error.code === 'ENOENT' || error.code === 'ECONNREFUSED' || error.code === 'ECONNRESET') connected(undefined);
      else reject(error);
    });
    socket.once('connect', () => connected(socket));
  });
}

function checkStatus(reply: ReturnType<typeof parseMessage>) {
  if (reply?.t === 'status' && reply.ready === true) return;
  throw firefoxUnavailable(
    reply?.t === 'status' && typeof reply.error === 'string' ? reply.error : 'Invalid Firefox startup response.',
  );
}

const closedDuringStartup = firefoxUnavailable('The Firefox Session holder closed during startup.');

async function waitForStartup(socket: Socket, signal: AbortSignal) {
  const status = Promise.withResolvers<ReturnType<typeof parseMessage>>();
  const close = () => status.reject(closedDuringStartup);
  const abort = () => status.reject(signal.reason);
  try {
    signal.throwIfAborted();
    socket.once('close', close);
    signal.addEventListener('abort', abort, { once: true });
    readClientLines(socket, (line) => status.resolve(parseMessage(line)));
    writeHolder(socket, { t: 'status' });
    checkStatus(await status.promise);
  } finally {
    signal.removeEventListener('abort', abort);
    socket.off('close', close);
    socket.destroy();
  }
}

function joinAttempt(ownerPath: string, pid: number) {
  try {
    // The descriptor keeps this attempt readable after the owner releases the lock.
    return { fd: openSync(ownerPath, 'r'), pid };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

async function waitForAttempt({ fd, pid }: NonNullable<ReturnType<typeof joinAttempt>>, signal: AbortSignal) {
  try {
    let report = Buffer.alloc(0);
    for (;;) {
      let ownerExited = false;
      try {
        process.kill(pid, 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
        ownerExited = true;
      }
      const chunk = readFileSync(fd);
      if (chunk.length) {
        report = Buffer.concat([report, chunk]);
        if (report.at(-1) === 0x0a) {
          checkStatus(parseMessage(report));
          return true;
        }
      }
      if (ownerExited) return false;
      await delay(10, undefined, { signal });
    }
  } finally {
    closeSync(fd);
  }
}

async function startHolder(home: string, path: string, signal: AbortSignal) {
  // A release holds both this server and the holder as bundled files.
  const holder = import.meta.url.endsWith('.mjs') ? '../firefox/session-holder.mjs' : '../firefox/session-holder.ts';
  const child = spawn(process.execPath, [fileURLToPath(new URL(holder, import.meta.url))], {
    detached: true, env: firefoxChildEnv(home), stdio: ['ignore', 'ignore', 'pipe'],
  });
  let report = '';
  let failure: string | undefined;
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { report = (report + chunk).slice(-4_096); });
  child.stderr.on('error', () => {});
  child.once('error', (error) => { failure = error.message; });
  const exited = new Promise<void>((resolve) => child.once('close', () => {
    failure ??= report.trim() || 'The Firefox Session holder exited before it could start.';
    resolve();
  }));
  child.unref();
  // Poll only for the private startup socket. Firefox chooses its own address inside the holder.
  try {
    for (;;) {
      const socket = await connect(path);
      if (socket) {
        try {
          return await waitForStartup(socket, signal);
        } catch (error) {
          if (error !== closedDuringStartup) throw error;
          // A fast exit can close the socket before the holder reads the status request.
          await Promise.race([exited, delay(500, undefined, { signal, ref: false })]);
          throw failure ? firefoxUnavailable(failure) : error;
        }
      }
      if (failure) throw firefoxUnavailable(failure);
      await delay(20, undefined, { signal });
    }
  } finally {
    // The detached holder can outlive the MCP server, including the server that started it.
    // Drain diagnostics while this MCP server is alive without keeping it running.
    const stderr = child.stderr as typeof child.stderr & { unref(): void };
    stderr.unref();
  }
}

function startupFailure(error: unknown, deadline: AbortSignal) {
  if (error instanceof ProtocolFailure) return error;
  return firefoxUnavailable(deadline.aborted ? 'Timed out starting the Firefox Session holder.'
    : `Could not start the Firefox Session holder. ${error instanceof Error ? error.message : ''}`.trimEnd());
}

/** Prepare Firefox for a tool that needs it. The tool boundary renders a ProtocolFailure. */
export async function ensureFirefox(state = resolveStateFolder(homedir(), process.env)): Promise<void> {
  if (process.platform !== 'linux') throw firefoxUnavailable('Firefox tools require Linux.');
  const deadline = AbortSignal.timeout(STARTUP_TIMEOUT_MS + 5_000);
  try {
    const paths = brokerPaths(resolve(state), HOLDER_SOCKET);
    for (;;) {
      const lock = await lockProcess(paths.run, '.firefox-start', deadline, joinAttempt);
      if ('joined' in lock) {
        if (await waitForAttempt(lock.joined, deadline)) return;
        continue;
      }
      try {
        let status: { t: 'status'; ready: boolean; error?: string } = { t: 'status', ready: true };
        try {
          const socket = await connect(paths.socket);
          if (socket) await waitForStartup(socket, deadline);
          else await startHolder(paths.home, paths.socket, deadline);
        } catch (error) {
          const failure = startupFailure(error, deadline);
          status = { t: 'status', ready: false, error: failure.message };
          throw failure;
        } finally {
          writeFileSync(lock.ownerPath, JSON.stringify(status) + '\n');
        }
      } finally {
        lock.unlock();
      }
      return;
    }
  } catch (error) {
    throw startupFailure(error, deadline);
  }
}
