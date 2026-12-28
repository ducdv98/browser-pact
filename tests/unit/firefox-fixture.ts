import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { jsonLines, listen, temporaryHome, within } from './broker-wire.ts';

export const holderEntry = fileURLToPath(new URL('../../firefox/session-holder.ts', import.meta.url));
export const startEntry = fileURLToPath(new URL('../fixtures/firefox/start.ts', import.meta.url));
export const nativeEntry = fileURLToPath(new URL('../fixtures/firefox/native-broker.ts', import.meta.url));
export const linux = { skip: process.platform !== 'linux' && 'The holder launches Firefox on Linux.', timeout: 15_000 };

export function launch(state: ReturnType<typeof temporaryHome>, entry: string, env: NodeJS.ProcessEnv, binaryOutput = false) {
  const child = spawn(process.execPath, [entry], {
    env: { ...process.env, BROWSER_PACT_HOME: state.home, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  if (!binaryOutput) child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
  const exited = new Promise<{ code: number | null; signal: string | null; stdout: string; stderr: string }>((resolve) => {
    child.once('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
  state.defer(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    try {
      await within(exited, 'process exit', 3_500);
    } catch (error) {
      child.kill('SIGKILL');
      await exited;
      throw error;
    }
  });
  return { child, exited, stderr: () => stderr };
}

export async function fakeFirefox(state: ReturnType<typeof temporaryHome>, name = 'firefox') {
  const browserEntry = fileURLToPath(new URL('../fixtures/firefox/browser.ts', import.meta.url));
  const executable = join(state.home, name);
  await writeFile(executable, `#!/bin/sh\nexec "${process.execPath}" "${browserEntry}" "$@"\n`, { mode: 0o700 });
  return executable;
}

export async function browserRecords(home: string) {
  const log = join(home, 'browser.jsonl');
  if (!existsSync(log)) return [];
  return (await readFile(log, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
}

export async function until<T>(check: () => Promise<T | undefined>, description: string, signal: AbortSignal) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(5_000)]);
  while (!deadline.aborted) {
    const value = await check();
    if (value !== undefined) return value;
    await delay(20);
  }
  throw new Error('Timed out waiting for ' + description);
}

export async function holderPeer(state: ReturnType<typeof temporaryHome>, signal: AbortSignal) {
  return until(async () => {
    const socket = createConnection(join(state.home, 'run', 'firefox-holder.sock'));
    const peer = jsonLines(socket);
    const connected = await new Promise<boolean>((resolve, reject) => {
      socket.once('connect', () => resolve(true));
      socket.once('error', (error: NodeJS.ErrnoException) => {
        socket.destroy();
        if (error.code === 'ENOENT' || error.code === 'ECONNREFUSED') resolve(false);
        else reject(error);
      });
    });
    if (!connected) return;
    state.defer(peer.destroy);
    return peer;
  }, 'holder socket', signal);
}

export async function firefoxSecret(pid: number) {
  const env = (await readFile(`/proc/${pid}/environ`, 'utf8')).split('\0');
  const name = 'BROWSER_PACT_FIREFOX_HOLDER_SECRET=';
  const secret = env.find((item) => item.startsWith(name))?.slice(name.length);
  assert.ok(secret && /^[\da-f]{64}$/.test(secret), 'Expected a fresh secret in Firefox’s environment.');
  return secret;
}

export async function brokerControl(state: ReturnType<typeof temporaryHome>) {
  const path = join(state.home, 'test-broker.sock');
  const server = createServer();
  await listen(server, path);
  state.defer(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return {
    path,
    async next() {
      const [socket] = await within(once(server, 'connection'), 'broker test control', 15_000);
      const peer = jsonLines(socket);
      state.defer(peer.destroy);
      return peer;
    },
  };
}
