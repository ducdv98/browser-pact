import { createInterface } from 'node:readline';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { formatWithOptions } from 'node:util';

import type { RunCall, RunError, RunReply, RunStart } from './run-sandbox.ts';

// macOS adds __CF_USER_TEXT_ENCODING to every process, even one started with an empty environment.
for (const name of Object.keys(process.env)) delete process.env[name];

const scriptSource = 'browser-run-script';
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const input = createInterface({ input: process.stdin });
const send = (message: object) => process.stdout.write(JSON.stringify(message) + '\n');

function scriptLine(error: Error) {
  const line = error.stack?.match(/browser-run-script:(\d+):\d+/)?.[1];
  // The async function constructor adds two lines before the body.
  return line === undefined ? undefined : Math.max(1, Number(line) - 2);
}

function serializeError(error: unknown): RunError {
  const thrown = error instanceof Error ? error : new Error(String(error));
  return {
    code: 'SCRIPT_ERROR',
    message: thrown.message,
    line: scriptLine(thrown),
  };
}

let terminal = false;
function fail(error: unknown, details?: RunError) {
  if (terminal) return;
  terminal = true;
  send({ type: 'fail', error: { ...serializeError(error), ...details } });
}

let replyTo: ((reply: RunReply) => void) | undefined;
input.on('line', (line) => {
  const message = JSON.parse(line) as RunStart | RunReply;
  if (message.type === 'start') void run(message);
  else replyTo?.(message);
});

async function run({ code, args }: RunStart) {
  let lastId = 0;
  let queue = Promise.resolve();
  const callErrors = new WeakMap<object, RunError>();
  const unhandled = new Map<Promise<unknown>, unknown>();
  process.on('unhandledRejection', (error, promise) => unhandled.set(promise, error));
  process.on('rejectionHandled', (promise) => unhandled.delete(promise));
  const failScript = (error: unknown) => fail(error, error instanceof Error ? callErrors.get(error) : undefined);

  function call(op: string, values: unknown[]) {
    const line = scriptLine(new Error()) ?? 1;
    // Serialize at the call site so later mutations of the arguments do not change the request.
    let serialized: string;
    const id = lastId + 1;
    try {
      const message: RunCall = { type: 'call', id, op, args: values, line };
      serialized = JSON.stringify(message);
    } catch (error) {
      return Promise.reject(error);
    }
    lastId = id;
    const result = queue.then(async () => {
      if (terminal) return;
      const reply = await new Promise<RunReply>((resolve) => {
        replyTo = resolve;
        process.stdout.write(serialized + '\n');
      });
      replyTo = undefined;
      if (reply.ok) return reply.value;
      const error = Object.assign(new Error(reply.error.message), { code: reply.error.code });
      callErrors.set(error, reply.error);
      throw error;
    });
    // Observe completion internally while leaving the returned promise rejectable by the script.
    queue = result.then(() => undefined, async () => {
      await nextTurn();
      if (unhandled.size) failScript(unhandled.values().next().value);
    });
    return result.then((value) => value);
  }

  let logCount = 0;
  function log(...values: unknown[]) {
    if (logCount >= 200) return;
    logCount += 1;
    const text = formatWithOptions({ depth: 3, maxArrayLength: 30, maxStringLength: 2000, customInspect: false }, ...values);
    send({ type: 'log', text: text.slice(0, 2000) });
  }

  const console = Object.assign(Object.create(globalThis.console), { log, info: log, warn: log, error: log, debug: log });
  globalThis.console = console;
  const operations = [
    'click', 'type', 'fill', 'select', 'press', 'hover', 'scroll', 'drag', 'upload', 'dialog',
    'navigate', 'reload', 'wait', 'sleep', 'snapshot', 'url', 'evaluate', 'step',
  ];
  const functions = operations.map((op) => (...values: unknown[]) => {
    if (op === 'evaluate' && typeof values[0] === 'function') {
      const source = `(${Function.prototype.toString.call(values[0])})`;
      values[0] = values.length === 1 ? `${source}()` : source;
    }
    return call(op, values);
  });
  const assert = (condition: unknown, message = 'Assertion failed.') => {
    if (!condition) throw new Error(String(message));
  };

  try {
    const body = new AsyncFunction(...operations, 'args', 'assert', 'log', 'console',
      `"use strict";${code}\n//# sourceURL=${scriptSource}`);
    const value = await body(...functions, args, assert, log, console);
    for (;;) {
      const pending = queue;
      await pending;
      await nextTurn();
      if (terminal) return;
      if (unhandled.size) return failScript(unhandled.values().next().value);
      if (pending === queue) break;
    }
    send({ type: 'done', value });
    terminal = true;
  } catch (error) {
    failScript(error);
  }
}
