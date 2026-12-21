import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { FRAME_INTERVAL } from './recorder.ts';

interface Reply {
  id?: number;
  result?: unknown;
  error?: { message: string };
}

/** The pipe keeps the temporary browser's debugging endpoint off the network. */
function launchChrome(profile: string) {
  const binary = process.env.BROWSER_PACT_CHROME_BIN ?? (process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');
  const child = spawn(binary, [
    '--headless', '--remote-debugging-pipe', `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--disable-extensions', '--disable-dev-shm-usage', '--allow-file-access-from-files',
    ...(process.env.BROWSER_PACT_CHROME_NO_SANDBOX === '1' ? ['--no-sandbox'] : []),
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
  const input = child.stdio[3] as Writable;
  const output = child.stdio[4] as Readable;
  const pending = new Map<number, ReturnType<typeof Promise.withResolvers<Reply>>>();
  const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
  let failure: Error | undefined;
  let details = '';
  function disconnect(error: Error) {
    failure ??= error;
    for (const request of pending.values()) request.reject(failure);
  }
  child.stderr!.setEncoding('utf8').on('data', (data: string) => { details = (details + data).slice(-2000); });
  child.on('error', disconnect);
  child.once('close', () => disconnect(new Error(`Headless Chrome closed its debugging pipe. ${details.trim()}`)));
  input.on('error', disconnect);
  output.on('error', disconnect);
  let buffer = '';
  output.setEncoding('utf8').on('data', (chunk: string) => {
    buffer += chunk;
    let end: number;
    while ((end = buffer.indexOf('\0')) >= 0) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      try {
        const reply: Reply = JSON.parse(line);
        if (reply.id !== undefined) pending.get(reply.id)?.resolve(reply);
      } catch (error) {
        disconnect(new Error('Invalid reply from headless Chrome.', { cause: error }));
      }
    }
  });
  let sequence = 0;
  async function send<T>(method: string, params: object = {}, sessionId?: string, timeout = 10_000): Promise<T> {
    if (failure) throw failure;
    const id = ++sequence;
    const request = Promise.withResolvers<Reply>();
    pending.set(id, request);
    const timer = setTimeout(() => request.reject(new Error(`Headless Chrome timed out during ${method}.`)), timeout);
    try {
      input.write(JSON.stringify({ id, method, params, sessionId }) + '\0');
      const reply = await request.promise;
      if (reply.error) throw new Error(`${method}: ${reply.error.message}`);
      return reply.result as T;
    } finally {
      clearTimeout(timer);
      pending.delete(id);
    }
  }
  return {
    send,
    async stop() {
      await send('Browser.close', {}, undefined, 1000).catch(() => undefined);
      if (!await Promise.race([closed.then(() => true), delay(1500, false, { ref: false })])) {
        child.kill('SIGKILL');
        await closed;
      }
    },
  };
}

export async function* renderRecording(path: string) {
  const profile = await mkdtemp(join(tmpdir(), 'bp-recording-'));
  try {
    const chrome = launchChrome(profile);
    try {
      const { targetId } = await chrome.send<{ targetId: string }>('Target.createTarget', { url: pathToFileURL(path).href });
      const { sessionId } = await chrome.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
      async function evaluate<T>(expression: string) {
        const reply = await chrome.send<{
          result: { value?: T }; exceptionDetails?: { text: string; exception?: { description?: string } };
        }>('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
        if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
        return reply.result.value;
      }
      let duration: number | undefined;
      const deadline = performance.now() + 10_000;
      while (duration === undefined && performance.now() < deadline) {
        duration = await evaluate<number>('window.recordingPlayer?.duration').catch((error: Error) => {
          if (!/Execution context was destroyed|Inspected target navigated or closed|Cannot find default execution context/i.test(error.message)) throw error;
          return undefined;
        });
        if (duration === undefined) await delay(25);
      }
      if (duration === undefined) throw new Error('The recording player could not load in headless Chrome.');
      for (let time = 0; time < duration; time += FRAME_INTERVAL) {
        const jpeg = await evaluate<string>(`window.recordingPlayer.jpeg(${time})`);
        if (!jpeg) throw new Error('The recording player did not render a frame.');
        yield Buffer.from(jpeg, 'base64');
      }
    } finally {
      await chrome.stop();
    }
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
}
