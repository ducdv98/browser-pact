import { execFile, spawn } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const profileOption = '--user-data-dir=';
/** macOS links /tmp and /var into /private, and a process can name either path. */
const unresolved = (path: string) => path.replace(/^\/private(?=\/(tmp|var)\/)/, '');

/** Signals a process, or a group when the id is negative. */
function signalIfPresent(id: number, signal: NodeJS.Signals) {
  try {
    process.kill(id, signal);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    // macOS answers EPERM for processes that have exited but are not reaped yet. stop() reports one that stays.
    if (code !== 'ESRCH' && !(code === 'EPERM' && process.platform === 'darwin')) throw error;
  }
}

interface Message {
  id?: number;
  result?: unknown;
  error?: { message: string };
}

interface Pending {
  resolve: (message: Message) => void;
  reject: (error: Error) => void;
}

/** The page went to another document while it was being read, so ask again. */
export const isNavigating = (error: Error) =>
  /Execution context was destroyed|Inspected target navigated or closed|Cannot find default execution context/i.test(error.message);

export class ChromePipe {
  readonly pid: number;
  private readonly exited: Promise<void>;
  private readonly input: Writable;
  /** Chrome's working folder, which holds its profile. */
  private readonly directory: string;
  private readonly profile?: string;
  private readonly pending = new Map<number, Pending>();
  /** Gets the events of the pages that this connection attached to. */
  onEvent?: (event: { method: string; params: unknown; sessionId?: string }) => void;
  private nextId = 0;
  private failure?: Error;

  constructor(binary: string, args: string[], env: NodeJS.ProcessEnv, cwd: string, logFd: number) {
    const child = spawn(binary, args, {
      cwd, env, detached: true, stdio: ['ignore', logFd, logFd, 'pipe', 'pipe'],
    });
    this.directory = unresolved(cwd);
    const profile = args.findLast((arg) => arg.startsWith(profileOption))?.slice(profileOption.length);
    this.profile = profile && unresolved(profile);
    // A failed spawn has no PID and is reported by the error event.
    this.pid = child.pid ?? 0;
    this.exited = new Promise((resolve) => { child.once('close', () => resolve()); });
    child.on('error', (error) => this.disconnect(error));
    child.once('exit', (code, signal) => {
      this.disconnect(new Error(`Chrome exited (${signal ?? code})`));
    });

    const input = child.stdio[3];
    const output = child.stdio[4];
    if (!(input instanceof Writable) || !(output instanceof Readable)) {
      throw new Error('Chrome debugging pipe is unavailable');
    }
    this.input = input;
    input.on('error', (error) => this.disconnect(error));
    output.on('error', (error) => this.disconnect(error));
    output.on('end', () => this.disconnect(new Error('Chrome closed the debugging pipe')));
    let buffer = '';
    output.setEncoding('utf8').on('data', (chunk: string) => {
      buffer += chunk;
      let end: number;
      while ((end = buffer.indexOf('\0')) !== -1) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        try {
          const message: Message & { method?: string; params?: unknown; sessionId?: string } = JSON.parse(frame);
          if (message.id !== undefined) this.pending.get(message.id)?.resolve(message);
          else if (message.method) this.onEvent?.({ method: message.method, params: message.params, sessionId: message.sessionId });
        } catch (error) {
          this.disconnect(new Error('Invalid Chrome debugging pipe message', { cause: error }));
        }
      }
    });
  }

  private disconnect(error: Error) {
    this.failure ??= error;
    for (const { reject } of this.pending.values()) reject(this.failure);
  }

  async send<T>(
    method: string, params = {}, sessionId?: string, signal = AbortSignal.timeout(10_000),
  ): Promise<T> {
    if (this.failure) throw this.failure;
    signal.throwIfAborted();
    const id = ++this.nextId;
    const request = JSON.stringify({ id, method, params, sessionId }) + '\0';
    const abort = () => this.pending.get(id)?.reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    try {
      const response = await new Promise<Message>((resolve, reject) => {
        this.pending.set(id, { resolve, reject });
        this.input.write(request);
      });
      if (response.error) throw new Error(`${method}: ${response.error.message}`);
      return response.result as T;
    } finally {
      this.pending.delete(id);
      signal.removeEventListener('abort', abort);
    }
  }

  async open(url: string, signal = AbortSignal.timeout(10_000)) {
    const local = url.startsWith('file:');
    const { targetId } = await this.send<{ targetId: string }>(
      'Target.createTarget', local ? { url, newWindow: true } : { url: 'about:blank' }, undefined, signal,
    );
    const page = await this.attach(targetId, signal);
    if (!local) {
      const result = await this.send<{ errorText?: string }>('Page.navigate', { url }, page.sessionId, signal);
      if (result.errorText) throw new Error(`Chrome could not open ${url}: ${result.errorText}`);
    }
    // The new target can emit a load for about:blank while the requested document is still loading.
    if (url !== 'about:blank') {
      const ready = () => page.evaluate<boolean>('document.readyState === "complete" && location.href !== "about:blank"', signal)
        .catch((error: Error) => {
          if (isNavigating(error)) return false;
          throw error;
        });
      while (!await ready()) {
        await delay(25, undefined, { signal });
      }
    }
    return page;
  }

  async attach(targetId: string, signal = AbortSignal.timeout(10_000)) {
    const { sessionId } = await this.send<{ sessionId: string }>(
      'Target.attachToTarget', { targetId, flatten: true }, undefined, signal,
    );
    return {
      targetId,
      sessionId,
      command: <T>(method: string, params = {}) => this.send<T>(method, params, sessionId),
      evaluate: async <T>(expression: string, deadline = AbortSignal.timeout(10_000)) => {
        const response = await this.send<{
          result: { value: T }; exceptionDetails?: { text: string; exception?: { description: string } };
        }>('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId, deadline);
        if (response.exceptionDetails) {
          throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
        }
        return response.result.value;
      },
      input: (method: string, params: object) => this.send(`Input.${method}`, params, sessionId),
    };
  }

  async stop() {
    if (!this.pid) return this.exited;
    // Chrome can close the pipe before it acknowledges Browser.close.
    await this.send('Browser.close', {}, undefined, AbortSignal.timeout(1_000)).catch(() => {});
    if (!await Promise.race([this.exited.then(() => true), delay(2_000, false, { ref: false })])) {
      this.signalGroup('SIGTERM');
      if (!await Promise.race([this.exited.then(() => true), delay(2_000, false, { ref: false })])) {
        this.signalGroup('SIGKILL');
        await this.exited;
      }
    }
    // Helpers can outlive Chrome, and some leave its process group. Any of them could write to the folder again.
    this.signalGroup('SIGKILL');
    for (let attempt = 0; attempt < 40; attempt++) {
      const survivors = await this.survivors();
      if (!survivors.length) return;
      for (const pid of survivors) {
        signalIfPresent(pid, 'SIGKILL');
      }
      await delay(25);
    }
    throw new Error(`Processes of Chrome ${this.pid} are still present after teardown: ${(await this.survivors()).join(', ')}`);
  }

  /**
   * Live members of Chrome's group, and processes outside it with an option that names its temporary folder.
   * Another browser can keep its profile in that folder, as a recording export does; it is left alone.
   */
  private async survivors() {
    const { stdout } = await execFileAsync('/bin/ps', ['-A', '-ww', '-o', 'pid=,pgid=,stat=,command='],
      { timeout: 1_000, maxBuffer: 16 * 1024 * 1024 });
    return stdout.split('\n').flatMap((line) => {
      const [, pid, group, state, command] = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line) ?? [];
      // A zombie still has a PID but cannot write to the folder.
      if (!pid || state.startsWith('Z') || Number(pid) === process.pid) return [];
      if (Number(group) === this.pid) return [Number(pid)];

      let usesDirectory = false;
      // ps flattens argv. Keep spaces in a value up to the next switch.
      for (const [, name, rawValue] of command.matchAll(/(?:^|\s)--([\w-]+)=(.*?)(?=\s+--[\w-]+(?:[=\s]|$)|$)/g)) {
        const value = unresolved(rawValue);
        if (name === 'user-data-dir' && value !== this.profile) return [];
        if (value === this.directory || value.startsWith(`${this.directory}/`)) usesDirectory = true;
      }
      return usesDirectory ? [Number(pid)] : [];
    });
  }

  private signalGroup(signal: NodeJS.Signals) {
    signalIfPresent(-this.pid, signal);
  }
}
