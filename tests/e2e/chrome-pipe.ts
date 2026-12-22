import { execFile, spawn } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

interface Message {
  id?: number;
  result?: unknown;
  error?: { message: string };
}

interface Pending {
  resolve: (message: Message) => void;
  reject: (error: Error) => void;
}

export class ChromePipe {
  readonly pid: number;
  private readonly exited: Promise<void>;
  private readonly input: Writable;
  private readonly pending = new Map<number, Pending>();
  private nextId = 0;
  private failure?: Error;

  constructor(binary: string, args: string[], env: NodeJS.ProcessEnv, cwd: string, logFd: number) {
    const child = spawn(binary, args, {
      cwd, env, detached: true, stdio: ['ignore', logFd, logFd, 'pipe', 'pipe'],
    });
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
          const message: Message = JSON.parse(frame);
          if (message.id !== undefined) this.pending.get(message.id)?.resolve(message);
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
          if (/Execution context was destroyed|Inspected target navigated or closed|Cannot find default execution context/i.test(error.message)) return false;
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
    // Wait for any helpers that were still alive when Chrome closed its pipes.
    if (!this.signalGroup('SIGKILL')) return;
    for (let attempt = 0; attempt < 40; attempt++) {
      if (!this.signalGroup(0)) return;
      // A zombie still has a PID but cannot write to the profile.
      const { stdout } = await execFileAsync('/bin/ps', ['-A', '-o', 'pgid=', '-o', 'stat='], { timeout: 1_000 });
      const hasLiveMember = stdout.split('\n').some((line) => {
        const [group, state] = line.trim().split(/\s+/);
        return Number(group) === this.pid && !state?.startsWith('Z');
      });
      if (!hasLiveMember) return;
      await delay(25);
    }
    throw new Error(`Chrome process group ${this.pid} is still present after teardown`);
  }

  private signalGroup(signal: NodeJS.Signals | 0) {
    try {
      process.kill(-this.pid, signal);
      return true;
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === 'ESRCH') return false;
      // macOS answers EPERM for a group whose last members have exited but are not reaped yet.
      if (code === 'EPERM' && process.platform === 'darwin') return true;
      throw error;
    }
  }
}
