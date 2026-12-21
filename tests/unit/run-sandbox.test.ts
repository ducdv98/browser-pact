import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

type RunOptions = ({ code: string; file?: never } | { file: string; code?: never }) & {
  args?: unknown;
  timeoutMs?: number;
  maxSteps?: number;
  call?: (op: string, args: unknown[], line: number) => Promise<unknown>;
  onLog?: (text: string) => void;
  signal?: AbortSignal;
};
type RunResult = {
  ok: boolean;
  steps: number;
  ms: number;
  result?: unknown;
  error?: { code: string; message: string; step?: number; op?: string; line?: number };
  logs: string[];
  trail: { n: number; op: string; detail: string; line: number; ms: number; ok: boolean }[];
};

async function run(options: RunOptions) {
  const modulePath = '../../mcp/run-sandbox.ts';
  const { runScript }: { runScript(options: RunOptions): Promise<RunResult> } = await import(modulePath);
  return runScript(options);
}

test('runs in a permissioned child with an empty environment and no IPC', async () => {
  const reply = await run({ code: `
    return {
      pid: process.pid, parent: process.ppid, env: Object.keys(process.env),
      file: process.permission.has('fs.read'), write: process.permission.has('fs.write'),
      child: process.permission.has('child'), worker: process.permission.has('worker'),
      ipc: typeof process.send,
    };
  ` });
  assert.equal(reply.ok, true);
  const { pid, parent, ...permissions } = reply.result as { pid: number; parent: number };
  assert.ok(Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid);
  assert.ok(parent > 0);
  assert.deepEqual(permissions, {
    env: [], file: false, write: false, child: false, worker: false, ipc: 'undefined',
  });
});

test('the child refuses file, process and worker operations and denies network on supported Node versions', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'run-sandbox-permissions-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'fixture.txt');
  await writeFile(file, 'readable by the parent');
  let received = 0;
  const server = createServer((_request, response) => { received++; response.end('loopback fixture'); });
  await new Promise<void>((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const network = Number(process.versions.node.split('.')[0]) >= 25;
  const reply = await run({
    args: { file, url: `http://127.0.0.1:${address.port}/`, network },
    code: `
      async function denied(action) {
        try { await action(); return 'allowed'; }
        catch (error) { return error.cause?.code ?? error.code; }
      }
      const builtin = name => process.getBuiltinModule(name);
      return [
        await denied(() => builtin('fs').readFileSync(args.file)),
        await denied(() => builtin('fs').writeFileSync(args.file, 'changed')),
        await denied(() => builtin('child_process').execFileSync(process.execPath, ['--version'])),
        await denied(() => new (builtin('worker_threads').Worker)('', { eval: true })),
        ...(args.network ? [await denied(() => fetch(args.url))] : []),
      ];
    `,
  });
  assert.equal(reply.ok, true);
  assert.deepEqual(reply.result, Array(network ? 5 : 4).fill('ERR_ACCESS_DENIED'));
  assert.equal(received, 0);
});

test('runs queued calls in order before returning, with JSON crossing in both directions', async () => {
  const operations: unknown[] = [];
  const reply = await run({
    args: { keep: 4, omit: undefined, number: NaN },
    code: `const value = await evaluate('document.title', { omit: undefined, number: Infinity });
click('#buy');
fill('#name', 'Ada');
return { args, value, omitted: undefined, values: [undefined, NaN] };`,
    call: async (op, args) => {
      operations.push([op, args]);
      await delay(20);
      return { title: 'Cart', omitted: undefined, value: NaN };
    },
  });
  assert.equal(reply.ok, true);
  assert.equal(reply.steps, 3);
  assert.deepEqual(operations, [
    ['evaluate', ['document.title', { number: null }]], ['click', ['#buy']], ['fill', ['#name', 'Ada']],
  ]);
  assert.deepEqual(reply.result, {
    args: { keep: 4, number: null }, value: { title: 'Cart', value: null }, values: [null, null],
  });
  assert.deepEqual(reply.trail.map(({ n, op, line, ok }) => ({ n, op, line, ok })), [
    { n: 1, op: 'evaluate', line: 1, ok: true },
    { n: 2, op: 'click', line: 2, ok: true },
    { n: 3, op: 'fill', line: 3, ok: true },
  ]);
});

test('throws ordinary call errors into the script and reports invalid targets', async () => {
  const call = async () => { throw Object.assign(new Error('Item is covered'), { code: 'ELEMENT_NOT_ACTIONABLE' }); };
  const caught = await run({
    code: "try { await click('#add'); } catch (error) { return [error.code, error.message]; }", call,
  });
  assert.equal(caught.ok, true);
  assert.deepEqual(caught.result, ['ELEMENT_NOT_ACTIONABLE', 'Item is covered']);
  assert.equal(caught.trail[0]?.ok, false);

  for (const target of [null, '']) {
    const invalid = await run({ code: 'await click(args);', args: target, call });
    assert.equal(invalid.ok, false);
    assert.equal(invalid.error?.code, 'BAD_REQUEST');
  }
  const focused = await run({ code: "await type(null, 'text'); await scroll({ target: null, dy: 10 });", call: async () => null });
  assert.equal(focused.ok, true);
});

test('rereads absolute script files and shares the evaluation file rules', { timeout: 10_000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'run-sandbox-file-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'flow.mjs');
  await writeFile(file, 'return args.count;');
  assert.equal((await run({ file, args: { count: 2 } })).result, 2);
  await writeFile(file, 'return args.count + 1;');
  assert.equal((await run({ file, args: { count: 2 } })).result, 3);

  const fifo = join(dir, 'pipe.js');
  assert.equal(spawnSync('mkfifo', [fifo]).status, 0);
  const oversized = join(dir, 'large.cjs');
  await writeFile(oversized, Buffer.alloc(1024 * 1024 + 1));
  for (const badFile of ['flow.mjs', join(dir, 'flow.txt'), oversized, fifo]) {
    await assert.rejects(() => run({ file: badFile }), { code: 'BAD_REQUEST' });
  }
  await assert.rejects(() => run({ code: ' '.repeat(100_001) }), { code: 'BAD_REQUEST' });
});

test('bounds logs and retains the last 40 calls', async () => {
  const received: string[] = [];
  const reply = await run({
    code: `
      console.log('console entry');
      for (let n = 0; n < 220; n++) log('x'.repeat(2100));
      for (let n = 0; n < 45; n++) await url();
      return 'finished';
    `,
    call: async () => 'http://localhost/', onLog: (line) => received.push(line),
  });
  assert.equal(reply.ok, true);
  assert.equal(reply.steps, 45);
  assert.equal(reply.result, 'finished');
  assert.equal(reply.logs.length, 200);
  assert.equal(reply.logs[0], 'console entry');
  assert.ok(reply.logs.every((line) => line.length <= 2000));
  assert.deepEqual(received, reply.logs);
  assert.equal(reply.trail.length, 40);
  assert.equal(reply.trail[0]?.n, 6);
  assert.equal(reply.trail.at(-1)?.n, 45);
});

test('kills a hung child on timeout and refuses calls past the step limit', { timeout: 10_000 }, async () => {
  const hung = await run({ code: 'while (true) {}', timeoutMs: 1_000 });
  assert.equal(hung.ok, false);
  assert.equal(hung.error?.code, 'TIMEOUT');
  assert.match(hung.error?.message ?? '', /1000 ms/);

  const calls: string[] = [];
  const limited = await run({
    code: "click('#one'); click('#two'); click('#three');", maxSteps: 2,
    call: async (_op, [target]) => { calls.push(String(target)); },
  });
  assert.equal(limited.ok, false);
  assert.equal(limited.error?.code, 'STEP_LIMIT');
  assert.deepEqual(calls, ['#one', '#two']);
});

test('a control stop cannot be caught and a sleeping child never resumes', { timeout: 10_000 }, async () => {
  for (const code of ['USER_IN_CONTROL', 'STOPPED', 'SPACE_CLOSED', 'EXTENSION_NOT_CONNECTED']) {
    const calls: unknown[] = [];
    const stopped = await run({
      code: "try { await click('#one'); } catch {} await click('#two');",
      call: async (_op, [target]) => {
        calls.push(target);
        throw Object.assign(new Error('Control changed'), { code });
      },
    });
    assert.deepEqual(calls, ['#one']);
    assert.equal(stopped.ok, false);
    assert.equal(stopped.error?.code, code);
    assert.match(stopped.error?.message ?? '', /browser_run stopped at step 1, line 1; the steps before it ran/);
  }

  const controller = new AbortController();
  const operations: string[] = [];
  const interrupted = await run({
    code: "log('sleeping'); await sleep(5_000); await click('#late');",
    signal: controller.signal,
    onLog: () => controller.abort(Object.assign(new Error('Space stopped'), { code: 'STOPPED' })),
    call: async (op) => { operations.push(op); },
  });
  assert.equal(interrupted.ok, false);
  assert.equal(interrupted.error?.code, 'STOPPED');
  assert.ok(interrupted.ms < 5_000);
  assert.ok(!operations.includes('click'), 'The sleeping script should never resume');
});

test('reports OOM and oversized child messages as SCRIPT_ERROR', { timeout: 25_000 }, async () => {
  const oom = await run({
    code: 'const retained = []; while (true) retained.push(Array(1_000_000).fill(retained.length));',
    timeoutMs: 10_000,
  });
  assert.equal(oom.ok, false);
  assert.equal(oom.error?.code, 'SCRIPT_ERROR');

  let calls = 0;
  const oversized = await run({
    code: "await evaluate('x'.repeat(64 * 1024 * 1024));",
    call: async () => { calls++; },
  });
  assert.equal(calls, 0, 'Oversized requests should be rejected before reaching the engine');
  assert.equal(oversized.ok, false);
  assert.equal(oversized.error?.code, 'SCRIPT_ERROR');
  assert.match(oversized.error?.message ?? '', /64\s*(?:MB|MiB)|message.*(?:large|limit)/i);
});
