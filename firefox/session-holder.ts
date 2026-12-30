import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { accessSync, constants, lstatSync, mkdirSync, existsSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import type { Socket } from 'node:net';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { MAX_BUFFER_BYTES, readClientLines } from '../broker/client-io.ts';
import { jsonObject, parseMessage } from '../broker/native-io.ts';
import { brokerPaths, listenPrivately } from '../broker/paths.ts';
import { resolveStateFolder } from '../shared/identity.ts';
import { openBiDi } from './bidi.ts';
import { createLeases } from './holder-leases.ts';
import { commandDeadlineMs, eventLine, COMMAND_TIMEOUT_MESSAGE, firefoxChildEnv, HOLDER_SECRET, HOLDER_SOCKET, STARTUP_TIMEOUT_MS, writeHolder } from './holder-wire.ts';

function firefoxPath(home: string) {
  const override = process.env.BROWSER_PACT_FIREFOX;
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
    ...(process.env.PATH ?? '').split(':').filter(Boolean).flatMap((dir) => [join(dir, 'firefox'), join(dir, 'firefox-esr')]),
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

/**
 * Whether a process has the profile open. A running Firefox holds its `.parentlock`; the file itself outlives it. A
 * second Firefox on the same profile would hand its start page to the one that runs, so none is started then.
 */
function profileInUse(profile: string) {
  const lock = join(realpathSync(profile), '.parentlock');
  // Another user's processes cannot be read, and do not use this profile.
  const read = <T>(work: () => T, otherwise: T) => { try { return work(); } catch { return otherwise; } };
  return readdirSync('/proc').some((pid) => /^\d+$/.test(pid) && Number(pid) !== process.pid
    && read(() => readdirSync(`/proc/${pid}/fd`), []).some((fd) => read(() => readlinkSync(`/proc/${pid}/fd/${fd}`), '') === lock));
}

/**
 * A release is installed with the extension in a folder that an update writes into, so that a reload of the extension
 * reads the new version. The installer marks the folders it makes with `release.json`; the updater of a release from
 * before Firefox support makes none for Firefox. From a source checkout it is the development build.
 */
function extensionFolder(home: string) {
  if (!import.meta.url.endsWith('.mjs')) return fileURLToPath(new URL('../dist/extension-firefox', import.meta.url));
  const folder = join(home, 'extension-firefox');
  if (!existsSync(join(folder, 'release.json'))) {
    throw new Error(`${folder} is missing or was not made by browser-pact. Move it aside if it is there, `
      + 'and run the browser-pact installer again.');
  }
  return folder;
}

function startFirefox(executable: string, home: string, profile: string, secret: string) {
  // A directly invoked holder may already have spawn logging enabled. Pass the secret
  // over a pipe so it never appears in Node's spawn options. exec preserves the group leader.
  const launcher = `
    IFS= read -r ${HOLDER_SECRET} || exit 1
    export ${HOLDER_SECRET}
    exec "$@" </dev/null
  `;
  const child = spawn('/bin/sh', ['-c', launcher, 'firefox', executable,
    '--no-remote', '--profile', profile, '--remote-debugging-port', '0', 'about:blank'], {
    detached: true,
    env: { ...firefoxChildEnv(home), MOZ_CRASHREPORTER_DISABLE: '1' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdin.on('error', () => {}); // An early launch failure can close the pipe before the write.
  child.stdin.end(secret + '\n');
  const address = Promise.withResolvers<URL>();
  for (const stream of [child.stdout, child.stderr]) {
    let tail = '';
    stream.setEncoding('utf8').on('data', (chunk: string) => {
      const output = tail + chunk;
      // Only dial the loopback address announced by this child.
      const endpoint = /(?:^|[\r\n])WebDriver BiDi listening on (ws:\/\/(?:127\.0\.0\.1|\[::1\]):\d+)\s/.exec(output)?.[1];
      if (endpoint) address.resolve(new URL('/session', endpoint));
      tail = output.slice(output.lastIndexOf('\n') + 1).slice(-512);
    });
  }
  const exited = new Promise<void>((done) => {
    child.once('exit', (code) => {
      const reason = code === 126 || code === 127
        ? 'Could not start Firefox. Check the Firefox executable.'
        : 'Firefox exited during startup. Close any Firefox window using the browser-pact profile and try again.';
      address.reject(new Error(reason));
      done();
    });
    child.once('error', (error: NodeJS.ErrnoException) => {
      address.reject(new Error(`Could not start Firefox (${error.code ?? 'launch failed'}). Check the Firefox executable.`));
      done();
    });
  });
  return { child, address: address.promise, exited };
}

function signalFirefox(child: ChildProcess, signal: NodeJS.Signals | 0) {
  if (child.pid === undefined) return false;
  try {
    return process.kill(-child.pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
    return false;
  }
}

type Status = { t: 'status'; ready: true } | { t: 'status'; ready: false; error: string };

async function main() {
  if (process.platform !== 'linux') throw new Error('The Firefox Session holder requires Linux.');
  process.umask(0o077);
  const home = resolve(resolveStateFolder(homedir(), process.env));
  const paths = brokerPaths(home, HOLDER_SOCKET);
  const shutdown = new AbortController();
  const secret = randomBytes(32).toString('hex');
  const secretBytes = Buffer.from(secret);
  const startup = Promise.withResolvers<Status>();
  const sockets = new Set<Socket>();
  let broker: Socket | undefined;
  let bidi: Awaited<ReturnType<typeof openBiDi>> | undefined;
  let browser: ReturnType<typeof startFirefox> | undefined;
  let waitingForAddress = true;
  const leases = createLeases((method, params) => bidi!.command(method, params, AbortSignal.timeout(commandDeadlineMs(method))));

  function forwardEvent(method: string, params: any) {
    leases.event(method, params);
    if (!broker || broker.destroyed) return;
    const { line, fail } = eventLine(method, params);
    if (line) broker.write(line + '\n');
    if (fail) {
      leases.sent('network.failRequest', { request: fail });
      void bidi!.command('network.failRequest', { request: fail }, AbortSignal.timeout(commandDeadlineMs('network.failRequest')))
        .catch(() => undefined);
    }
  }

  function describe(error: unknown) {
    return error instanceof Error ? error.message.replaceAll(secret, '<secret>').slice(0, 2_000) : 'Firefox failed.';
  }

  async function forward(socket: Socket, id: number, method: string, params: object, signal: AbortSignal) {
    const deadline = AbortSignal.timeout(commandDeadlineMs(method, params));
    try {
      const status = await startup.promise;
      if (!status.ready) throw new Error(status.error);
      // Firefox carries out what it has been sent, whether the Broker waits for it or not, so the answer is taken
      // also when the Broker has gone, to know what there is to undo.
      signal.throwIfAborted();
      const releases = leases.released;
      const sent = bidi!.command(method, params, deadline);
      leases.sent(method, params);
      const result = await sent;
      const change = leases.remember(method, params, result);
      if (releases !== leases.released) return void leases.undo(change);
      if (socket.destroyed) return;
      const reply = JSON.stringify({ t: 'result', id, ok: true, result });
      if (Buffer.byteLength(reply) > MAX_BUFFER_BYTES) throw new Error('Firefox command reply exceeds 4 MiB.');
      socket.write(reply + '\n');
    } catch (error) {
      if (socket.destroyed) return;
      const timedOut = deadline.aborted && error === deadline.reason;
      writeHolder(socket, {
        t: 'result', id, ok: false,
        code: timedOut ? 'TIMEOUT' : 'INTERNAL',
        error: timedOut ? COMMAND_TIMEOUT_MESSAGE : describe(error),
      });
    }
  }

  const server = createServer((socket) => {
    sockets.add(socket);
    const lifetime = new AbortController();
    const timer = setTimeout(() => socket.destroy(), 5_000);
    let statusOnly = false;
    socket.on('error', () => socket.destroy());
    socket.once('close', () => {
      clearTimeout(timer);
      sockets.delete(socket);
      if (broker === socket) {
        broker = undefined;
        void leases.release();
      }
      lifetime.abort();
    });
    readClientLines(socket, (line) => {
      if (statusOnly) return;
      const message = parseMessage(line);
      if (broker !== socket) {
        clearTimeout(timer);
        if (message?.t === 'status') {
          statusOnly = true;
          void startup.promise.then((status) => {
            if (!socket.destroyed) {
              const reply = status.ready && !bidi?.connected
                ? { t: 'status', ready: false, error: 'The Firefox session was lost. Close and restart Firefox.' }
                : status;
              socket.end(JSON.stringify(reply) + '\n');
            }
          });
          return;
        }
        const candidate = message?.secret;
        if (message?.t !== 'hello' || typeof candidate !== 'string') return socket.destroy();
        const supplied = Buffer.from(candidate);
        if (supplied.length !== secretBytes.length || !timingSafeEqual(supplied, secretBytes)) return socket.destroy();
        // A replacement can authenticate before the old broker's close event arrives.
        broker?.destroy();
        if (broker) void leases.release();
        broker = socket;
        writeHolder(socket, { t: 'welcome' });
        return;
      }
      if (message?.t !== 'command' || typeof message.id !== 'number' || !Number.isSafeInteger(message.id) ||
          typeof message.method !== 'string' || !jsonObject(message.params)) return socket.destroy();
      const { id, method, params } = message;
      if (method === 'session.new' || method === 'session.end') {
        writeHolder(socket, { t: 'result', id, ok: false, error: 'Only the holder manages the Firefox session.' });
        return;
      }
      void forward(socket, id, method, params, lifetime.signal);
    });
  });

  const stop = () => shutdown.abort(new Error('The Firefox Session holder was stopped.'));
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  try {
    if (!await listenPrivately(server, paths, AbortSignal.timeout(STARTUP_TIMEOUT_MS))) return;
    server.on('error', (error) => shutdown.abort(error));
    const deadline = AbortSignal.any([shutdown.signal, AbortSignal.timeout(STARTUP_TIMEOUT_MS)]);
    const aborted = Promise.withResolvers<never>();
    const abort = () => aborted.reject(deadline.reason);
    deadline.addEventListener('abort', abort, { once: true });
    // The startup race observes the deadline, including one that occurs before Firefox announces its address.
    void aborted.promise.catch(() => {});
    try {
      deadline.throwIfAborted();
      const profile = join(home, 'firefox-profile');
      mkdirSync(profile, { recursive: true, mode: 0o700 });
      if (!lstatSync(profile).isDirectory()) throw new Error('Expected a Firefox profile directory inside the state folder.');
      if (profileInUse(profile)) {
        throw new Error('Firefox is still running with the browser-pact profile, and browser-pact has no connection to it. '
          + 'Close and restart Firefox.');
      }
      // Before Firefox, which would be of no use without it.
      const extension = extensionFolder(home);
      browser = startFirefox(firefoxPath(home), home, profile, secret);
      const exited = browser.exited.then(() => {
        if (!shutdown.signal.aborted) shutdown.abort(new Error('Firefox exited during startup.'));
      });
      const endpoint = await Promise.race([browser.address, aborted.promise]);
      waitingForAddress = false;
      bidi = await openBiDi(endpoint, deadline, forwardEvent);
      // Without this Firefox answers every prompt itself, also the Person's own. Firefox suppresses the file pickers of the
      // whole browser for any answer to them, and accepts leave-page warnings unless one handler covers them.
      await bidi.command('session.new', { capabilities: { alwaysMatch: { unhandledPromptBehavior: { default: 'ignore' } } } }, deadline);
      await bidi.command('webExtension.install', {
        extensionData: { type: 'path', path: extension },
      }, deadline);
      startup.resolve({ t: 'status', ready: true });
      deadline.removeEventListener('abort', abort);
      if (!shutdown.signal.aborted) {
        await Promise.race([exited, new Promise<void>((done) => shutdown.signal.addEventListener('abort', () => done(), { once: true }))]);
      }
    } catch (error) {
      const failedBrowser = browser;
      browser = undefined;
      await endFirefox(failedBrowser);
      let reason = `Could not start the Firefox session. ${describe(error)}`;
      if (deadline.reason instanceof Error && deadline.reason.name === 'TimeoutError') {
        reason = waitingForAddress
          ? 'Firefox did not become ready. Close any Firefox window using the browser-pact profile and try again.'
          : 'Firefox did not establish its WebDriver BiDi session and install the extension within 30 seconds.';
      }
      startup.resolve({ t: 'status', ready: false, error: reason });
      process.stderr.write(reason + '\n');
      process.exitCode = 1;
    } finally {
      deadline.removeEventListener('abort', abort);
    }
  } finally {
    await endFirefox(browser);
    if (server.listening) server.close();
    bidi?.close();
    for (const socket of sockets) {
      const drain = setTimeout(() => socket.destroy(), 1_000);
      drain.unref();
      socket.once('close', () => clearTimeout(drain));
      socket.destroySoon();
    }
    process.removeListener('SIGTERM', stop);
    process.removeListener('SIGINT', stop);
  }
}

async function endFirefox(browser: ReturnType<typeof startFirefox> | undefined) {
  if (!browser) return;
  const { child, exited } = browser;
  try {
    // The detached process is the group leader. Its exit says nothing about the remaining members.
    if (!signalFirefox(child, 'SIGTERM')) return;
    const deadline = performance.now() + 2_000;
    while (signalFirefox(child, 0)) {
      if (performance.now() >= deadline) {
        signalFirefox(child, 'SIGKILL');
        await Promise.race([exited, delay(500, undefined, { ref: false })]);
        break;
      }
      await delay(50);
    }
  } finally {
    child.stdout.destroy();
    child.stderr.destroy();
    child.unref();
  }
}

if (import.meta.main) {
  await main().catch((error: unknown) => {
    process.exitCode = 1;
    process.stderr.write((error instanceof Error ? error.message : 'The Firefox Session holder failed.') + '\n');
  });
}
