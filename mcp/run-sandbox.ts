import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { ProtocolFailure } from '../shared/protocol-error.ts';
import { readEvaluationFile } from './evaluation-file.ts';

const MAX_MESSAGE_BYTES = 64 * 1024 * 1024;
// A release ships the child as a bundled script; a checkout runs the TypeScript source.
const bundledChild = existsSync(new URL('./run-worker.mjs', import.meta.url));
const childSource = readFileSync(new URL(bundledChild ? './run-worker.mjs' : './run-child.ts', import.meta.url), 'utf8');
const supervisor = fileURLToPath(new URL('./run-child.sh', import.meta.url));
const stopCodes = new Set(['USER_IN_CONTROL', 'STOPPED', 'SPACE_CLOSED', 'EXTENSION_NOT_CONNECTED', 'TAB_CLOSED', 'TAB_NOT_IN_SPACE']);
export const isRunStop = (code: string) => stopCodes.has(code);

export interface RunError {
  code: string;
  message: string;
  step?: number;
  op?: string;
  line?: number;
}

export interface RunCall {
  type: 'call';
  id: number;
  op: string;
  args: unknown[];
  line: number;
}

export interface RunStart {
  type: 'start';
  code: string;
  args?: unknown;
  filename: string;
}

export type RunReply = { type: 'reply'; id: number } & (
  { ok: true; value: unknown } | { ok: false; error: RunError }
);

interface TrailEntry {
  n: number;
  op: string;
  detail: string;
  line: number;
  ms: number;
  ok: boolean;
}

export interface RunResult {
  ok: boolean;
  steps: number;
  ms: number;
  result?: unknown;
  error?: RunError;
  logs: string[];
  trail: TrailEntry[];
}

type Source = { code: string; file?: never } | { file: string; code?: never };
type RunOptions = Source & {
  args?: unknown;
  timeoutMs?: number;
  maxSteps?: number;
  call?: (op: string, args: unknown[], line: number, signal: AbortSignal) => Promise<unknown>;
  onLog?: (text: string) => void;
  signal?: AbortSignal;
  onEnd?: () => void;
};

function badRequest(message: string): never {
  throw new ProtocolFailure({ code: 'BAD_REQUEST', message });
}

function errorInfo(error: unknown, fallback: string): RunError {
  if (!(error instanceof Error)) return { code: fallback, message: String(error) };
  return { code: 'code' in error && typeof error.code === 'string' ? error.code : fallback, message: error.message };
}

function target(value: unknown, nullable = false) {
  if (value === null && nullable) return;
  if (typeof value !== 'string' || !value.trim()) badRequest('Pass a non-empty target.');
}

function validateTargets(op: string, args: unknown[]) {
  if (['click', 'fill', 'select', 'hover', 'upload', 'drag'].includes(op)) target(args[0]);
  if (op === 'drag') target(args[1]);
  if (op === 'type') target(args[0], true);
  if (op === 'scroll' && args[0] && typeof args[0] === 'object' && 'target' in args[0]) target(args[0].target, true);
}

function callDetail({ op, args }: RunCall) {
  // Keep selectors and step titles for diagnosis without including typed text or page code.
  if (['click', 'type', 'fill', 'select', 'hover', 'drag', 'upload', 'press', 'step'].includes(op)) {
    return args.slice(0, op === 'drag' ? 2 : 1).map((arg) => typeof arg === 'string' ? arg.slice(0, 200) : '').join(' → ');
  }
  if (op === 'sleep' && typeof args[0] === 'number') return `${args[0]} ms`;
  return '';
}

export async function runScript(options: RunOptions): Promise<RunResult> {
  const { file, timeoutMs = 120_000, maxSteps = 1000 } = options;
  if ((options.code === undefined) === (file === undefined)) badRequest('Pass exactly one of file or script.');
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 600_000) badRequest('timeoutMs must be between 1000 and 600000.');
  if (!Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > 5000) badRequest('maxSteps must be between 1 and 5000.');
  if (options.code !== undefined && [...options.code].length > 100_000) badRequest('The inline script must be at most 100,000 characters.');
  const code = file === undefined ? options.code! : await readEvaluationFile(file);
  const start: RunStart = { type: 'start', code, args: options.args, filename: file ?? '<inline>' };
  const startLine = JSON.stringify(start) + '\n';

  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  const logs: string[] = [];
  const trail: TrailEntry[] = [];
  let steps = 0;
  let active: { entry: TrailEntry; began: number } | undefined;

  const stopError = ({ code, message }: RunError) => {
    const last = active?.entry ?? trail.at(-1);
    const line = last?.line ?? 1;
    return { code, message: `${message} browser_run stopped at step ${steps}, line ${line}; the steps before it ran.`,
      step: steps, op: last?.op, line };
  };

  if (options.signal?.aborted) {
    return { ok: false, error: stopError(errorInfo(options.signal.reason, 'STOPPED')), steps, ms: elapsed(), logs, trail };
  }

  const child = spawn('/bin/sh', [supervisor, process.execPath, '--permission', '--no-experimental-sqlite',
    '--trace-event-file-pattern=/dev/null', '--freeze-flags-after-init', '--max-old-space-size=256',
    bundledChild ? '--input-type=module' : '--input-type=module-typescript', '-e', childSource], {
    env: {}, stdio: ['pipe', 'pipe', 'ignore', 'pipe'],
  });
  const stdin = child.stdin!;
  const stdout = child.stdout!;
  const watchdog = child.stdio[3]!;
  const { promise, resolve } = Promise.withResolvers<RunResult>();
  const lifetime = new AbortController();
  let outcome: RunResult | undefined;
  let parts: Buffer[] = [];
  let length = 0;

  function record({ entry, began }: NonNullable<typeof active>, ok: boolean) {
    entry.ms = Math.round(performance.now() - began);
    entry.ok = ok;
    trail.push(entry);
    if (trail.length > 40) trail.shift();
    active = undefined;
  }

  function finish(error?: RunError, result?: unknown) {
    if (outcome) return;
    if (active) record(active, false);
    outcome = { ok: error === undefined, steps, ms: elapsed(), logs, trail,
      ...(error ? { error } : result === undefined ? {} : { result }) };
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', abort);
    // Closing the liveness pipe kills and reaps the worker, including one stuck in synchronous code.
    watchdog.destroy();
    stdin.destroy();
    stdout.destroy();
    parts = [];
    length = 0;
    lifetime.abort(new ProtocolFailure({ code: 'STOPPED', message: 'This script run has ended.' }));
    options.onEnd?.();
  }

  const abort = () => finish(stopError(errorInfo(options.signal?.reason, 'STOPPED')));
  const crashed = () => finish({ code: 'SCRIPT_ERROR', message: 'The script process exited before returning a result.' });
  const invalidMessage = () => finish({ code: 'SCRIPT_ERROR', message: 'The script process sent an invalid message.' });
  const timer = setTimeout(() => finish({ code: 'TIMEOUT', message: `The script did not finish within ${timeoutMs} ms.`,
    step: active?.entry.n, op: active?.entry.op, line: active?.entry.line }), timeoutMs);
  options.signal?.addEventListener('abort', abort, { once: true });
  child.once('error', crashed);
  child.once('close', () => { crashed(); resolve(outcome!); });
  watchdog.on('error', crashed);
  stdin.on('error', crashed);
  stdout.on('error', crashed);
  stdout.on('end', crashed);

  async function handleCall(message: RunCall) {
    const { id, args, line, op } = message;
    if (active || id !== steps + 1 || !Array.isArray(args) || typeof op !== 'string' || !Number.isSafeInteger(line) || line < 1) {
      invalidMessage();
      return;
    }
    if (steps >= maxSteps) {
      finish({ code: 'STEP_LIMIT', message: `The script exceeded its limit of ${maxSteps} steps.`, step: steps + 1, op, line });
      return;
    }
    const began = performance.now();
    const call = { began, entry: { n: ++steps, op, detail: callDetail(message), line, ms: 0, ok: false } };
    active = call;
    let reply: RunReply;
    try {
      validateTargets(op, args);
      let value: unknown;
      if (op === 'sleep') {
        if (!Number.isInteger(args[0]) || Number(args[0]) < 0 || Number(args[0]) > 600_000) badRequest('Pass a sleep duration from 0 to 600000 ms.');
        await delay(Number(args[0]), undefined, { signal: lifetime.signal });
      } else {
        if (!options.call) badRequest(`No handler for ${op}.`);
        value = await options.call(op, args, line, lifetime.signal);
      }
      reply = { type: 'reply', id, ok: true, value };
    } catch (error) {
      if (outcome) return;
      const info = errorInfo(error, 'SCRIPT_ERROR');
      if (isRunStop(info.code)) { finish(stopError(info)); return; }
      reply = { type: 'reply', id, ok: false, error: { ...info, step: steps, op, line } };
    }
    if (outcome) return;
    try {
      stdin.write(JSON.stringify(reply) + '\n');
      record(call, reply.ok);
    } catch {
      finish({ code: 'SCRIPT_ERROR', message: 'A browser call returned a value that could not be serialized.', step: steps, op, line });
    }
  }

  function receive(buffer: Buffer) {
    try {
      const message = JSON.parse(buffer.toString('utf8'));
      switch (message?.type) {
        case 'call': void handleCall(message).catch(invalidMessage); break;
        case 'log': {
          if (typeof message.text !== 'string') return invalidMessage();
          if (logs.length === 200) break;
          const line = message.text.slice(0, 2000);
          logs.push(line);
          options.onLog?.(line);
          break;
        }
        case 'done': if (active) invalidMessage(); else finish(undefined, message.value); break;
        case 'fail': {
          const error = message.error;
          if (typeof error?.code !== 'string' || typeof error?.message !== 'string') return invalidMessage();
          finish(error);
          break;
        }
        default: invalidMessage();
      }
    } catch {
      invalidMessage();
    }
  }

  stdout.on('data', (chunk: Buffer) => {
    let start = 0;
    while (!outcome && start < chunk.length) {
      const newline = chunk.indexOf(0x0a, start);
      const end = newline < 0 ? chunk.length : newline;
      length += end - start;
      if (length > MAX_MESSAGE_BYTES) {
        finish({ code: 'SCRIPT_ERROR', message: 'A script message exceeded 64 MB.' });
        return;
      }
      parts.push(chunk.subarray(start, end));
      if (newline < 0) return;
      const buffer = parts.length === 1 ? parts[0] : Buffer.concat(parts, length);
      parts = [];
      length = 0;
      start = end + 1;
      receive(buffer);
    }
  });
  stdin.write(startLine);
  return promise;
}
