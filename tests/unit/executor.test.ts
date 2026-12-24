import assert from 'node:assert/strict';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { beforeEach, test, type TestContext } from 'node:test';
import { SpaceExecutor } from '../../shared/executor.ts';

const owner = 'agent-a';
const otherAgent = 'agent-b';
const run = { kind: 'run' } as const;
const wait = { kind: 'wait' } as const;
const notOwner = {
  kind: 'reject',
  code: 'NOT_OWNER',
  message: 'This agent does not own the space. Use space_claim first.',
} as const;

beforeEach((context) => {
  (context as TestContext).mock.timers.enable({ apis: ['setTimeout', 'Date'] });
});

function checkOwner(agent: string) {
  return agent === owner ? run : notOwner;
}

async function advanceClock(context: TestContext, milliseconds: number) {
  context.mock.timers.tick(milliseconds);
  await nextTurn();
}

function observeSettlement(command: Promise<unknown>) {
  let settled = false;
  function markSettled() {
    settled = true;
  }
  void command.then(markSettled, markSettled);
  return () => settled;
}

test('commands in a Space run one at a time in arrival order', async () => {
  const executor = new SpaceExecutor({ gate: checkOwner });
  const firstWork = Promise.withResolvers<string>();
  const secondWork = Promise.withResolvers<string>();
  const started: string[] = [];

  const first = executor.enqueue({
    agent: owner,
    run: () => {
      started.push('first');
      return firstWork.promise;
    },
  });
  const second = executor.enqueue({
    agent: owner,
    run: () => {
      started.push('second');
      return secondWork.promise;
    },
  });
  const third = executor.enqueue({
    agent: owner,
    run: () => {
      started.push('third');
      return 'third';
    },
  });

  await nextTurn();
  assert.deepEqual(started, ['first']);

  firstWork.resolve('first');
  await nextTurn();
  assert.deepEqual(started, ['first', 'second']);

  secondWork.resolve('second');
  assert.deepEqual(await Promise.all([first, second, third]), ['first', 'second', 'third']);
  assert.deepEqual(started, ['first', 'second', 'third']);
});

test('a running command in one Space leaves another Space free to run', async () => {
  const firstSpace = new SpaceExecutor({ gate: checkOwner });
  const secondSpace = new SpaceExecutor({ gate: checkOwner });
  const active = Promise.withResolvers<string>();
  const started = Promise.withResolvers<void>();
  const first = firstSpace.enqueue({
    agent: owner,
    run: () => {
      started.resolve();
      return active.promise;
    },
  });
  const firstSettled = observeSettlement(first);

  await started.promise;
  const second = secondSpace.enqueue({ agent: owner, run: () => 'second Space' });
  assert.equal(await second, 'second Space');
  assert.equal(firstSettled(), false);

  active.resolve('first Space');
  assert.equal(await first, 'first Space');
});

test('the gate checks a command at the head using the current owner', async () => {
  let currentOwner = owner;
  const checked: string[] = [];
  const executor = new SpaceExecutor({
    gate: (agent: string) => {
      checked.push(agent);
      return agent === currentOwner ? run : notOwner;
    },
  });
  const active = Promise.withResolvers<void>();
  const first = executor.enqueue({ agent: owner, run: () => active.promise });
  const queued = executor.enqueue({
    agent: owner,
    run: () => assert.fail('A command from the former owner reached the browser'),
  });
  const denied = assert.rejects(queued, { code: notOwner.code, message: notOwner.message });

  await nextTurn();
  assert.deepEqual(checked, [owner]);

  currentOwner = otherAgent;
  active.resolve();
  await Promise.all([first, denied]);
  assert.deepEqual(checked, [owner, owner]);
});

test('a paused command waits until notify rechecks the gate on Resume', async (context) => {
  let decision: typeof run | typeof wait = wait;
  const executor = new SpaceExecutor({ gate: () => decision });
  const started: string[] = [];
  const command = executor.enqueue({
    agent: owner,
    run: () => {
      started.push('command');
      return 'done';
    },
  });
  const settled = observeSettlement(command);

  await nextTurn();
  await advanceClock(context, 119_999);
  assert.equal(settled(), false);
  assert.deepEqual(started, []);

  decision = run;
  executor.notify();
  assert.equal(await command, 'done');
  assert.deepEqual(started, ['command']);
});

test('a paused command times out 120 s after it first waits at the head', async (context) => {
  let decision: typeof run | typeof wait = run;
  const executor = new SpaceExecutor({ gate: () => decision });
  const active = Promise.withResolvers<void>();
  const first = executor.enqueue({ agent: owner, run: () => active.promise });
  const paused = executor.enqueue({
    agent: owner,
    run: () => assert.fail('The paused command reached the browser'),
  });
  const settled = observeSettlement(paused);

  await nextTurn();
  await advanceClock(context, 10_000);
  decision = wait;
  active.resolve();
  await first;
  await nextTurn();

  await advanceClock(context, 60_000);
  executor.notify();
  await nextTurn();
  await advanceClock(context, 59_999);
  assert.equal(settled(), false);

  await advanceClock(context, 1);
  assert.equal(settled(), true);
  await assert.rejects(paused, {
    code: 'AGENT_PAUSED_TIMEOUT',
    message: 'The human paused the agent and did not resume within 120000 ms.',
  });
});

test('a pause stops the deadline of a running command and ends it after 120 s', async (context) => {
  const executor = new SpaceExecutor({ gate: checkOwner });
  const command = executor.enqueue({ agent: owner, deadlineMs: 10_000, run: () => new Promise(() => undefined) });
  const settled = observeSettlement(command);
  await nextTurn();
  await advanceClock(context, 9_000);
  for (const pauseMs of [100_000, 119_999]) {
    executor.setPaused(true);
    await advanceClock(context, pauseMs);
    executor.setPaused(false);
  }
  await advanceClock(context, 999);
  assert.equal(settled(), false);
  await advanceClock(context, 1);
  await assert.rejects(command, { code: 'TIMEOUT' });

  const paused = executor.enqueue({ agent: owner, deadlineMs: 10_000, run: () => new Promise(() => undefined) });
  void paused.catch(() => undefined);
  await nextTurn();
  executor.setPaused(true);
  await advanceClock(context, 120_000);
  await assert.rejects(paused, { code: 'AGENT_PAUSED_TIMEOUT', message: 'The human paused the agent and did not resume within 120000 ms.' });
  assert.equal(executor.pauses, 3);
});

test('cancelQueued rejects every waiting command with the supplied error', async () => {
  const executor = new SpaceExecutor({ gate: checkOwner });
  const active = Promise.withResolvers<string>();
  const first = executor.enqueue({ agent: owner, run: () => active.promise });
  const firstSettled = observeSettlement(first);
  const cancelled: string[] = [];
  const queued = ['second', 'third'].map((name) => executor.enqueue({
    agent: owner,
    run: () => {
      cancelled.push(name);
      return name;
    },
  }));
  const message = 'The human took over this space; wait until they give control back.';
  const rejected = Promise.all(queued.map((command) =>
    assert.rejects(command, { code: 'USER_IN_CONTROL', message }),
  ));

  await nextTurn();
  executor.cancelQueued('USER_IN_CONTROL', message);
  await rejected;
  assert.equal(firstSettled(), false);

  active.resolve('first');
  assert.equal(await first, 'first');
  assert.equal(await executor.enqueue({ agent: owner, run: () => 'new command' }), 'new command');
  assert.deepEqual(cancelled, []);
});

test('cancelQueued includes the paused command at the head', async () => {
  const executor = new SpaceExecutor({ gate: () => wait });
  const command = executor.enqueue({
    agent: owner,
    run: () => assert.fail('The cancelled command reached the browser'),
  });
  const message = 'The agent was stopped.';
  const rejected = assert.rejects(command, { code: 'STOPPED', message });

  await nextTurn();
  executor.cancelQueued('STOPPED', message);
  await rejected;
});

test('exclusive work runs between commands and goes ahead of runnable queued work', async () => {
  const executor = new SpaceExecutor({ gate: checkOwner });
  const active = Promise.withResolvers<void>();
  const exclusiveWork = Promise.withResolvers<string>();
  const started: string[] = [];

  const first = executor.enqueue({
    agent: owner,
    run: () => {
      started.push('first');
      return active.promise;
    },
  });
  const queued = executor.enqueue({
    agent: owner,
    run: () => {
      started.push('queued');
      return 'queued';
    },
  });
  const exclusive = executor.exclusive(() => {
    started.push('exclusive');
    return exclusiveWork.promise;
  });

  await nextTurn();
  assert.deepEqual(started, ['first']);

  active.resolve();
  await first;
  await nextTurn();
  assert.deepEqual(started, ['first', 'exclusive']);

  exclusiveWork.resolve('exclusive');
  assert.equal(await exclusive, 'exclusive');
  assert.equal(await queued, 'queued');
  assert.deepEqual(started, ['first', 'exclusive', 'queued']);
});

test('exclusive work bypasses the gate while a queued command is paused', async () => {
  let decision: typeof run | typeof wait = wait;
  const executor = new SpaceExecutor({ gate: () => decision });
  const queued = executor.enqueue({ agent: owner, run: () => 'queued' });
  const settled = observeSettlement(queued);
  await nextTurn();

  assert.equal(await executor.exclusive(() => 'exclusive'), 'exclusive');
  assert.equal(settled(), false);

  decision = run;
  executor.notify();
  assert.equal(await queued, 'queued');
});

const deadlines = [
  { name: 'defaults to 45 s', options: {}, expiresAt: 45_000 },
  { name: 'accepts a raised 90 s deadline', options: { deadlineMs: 90_000 }, expiresAt: 90_000 },
  { name: 'accepts a 300 s deadline', options: { deadlineMs: 300_000 }, expiresAt: 300_000 },
  { name: 'clamps deadlines above 300 s', options: { deadlineMs: 450_000 }, expiresAt: 300_000 },
  { name: 'clamps deadlines below 1 s', options: { deadlineMs: 100 }, expiresAt: 1_000 },
];

for (const { name, options, expiresAt } of deadlines) {
  test(`a hung command ${name} and the queue moves on at expiry`, async (context) => {
    const executor = new SpaceExecutor({ gate: checkOwner });
    const hung = Promise.withResolvers<never>();
    const command = executor.enqueue({ agent: owner, run: () => hung.promise, ...options });
    const settled = observeSettlement(command);

    await nextTurn();
    await advanceClock(context, expiresAt - 1);
    assert.equal(settled(), false);

    const following = executor.enqueue({ agent: owner, run: () => 'following command' });
    const followingSettled = observeSettlement(following);
    await nextTurn();
    assert.equal(followingSettled(), false);

    await advanceClock(context, 1);
    assert.equal(settled(), true);
    await assert.rejects(command, { code: 'TIMEOUT' });
    assert.equal(await following, 'following command');
  });
}

const bypassMethods = [
  'Fetch.continueRequest',
  'Fetch.continueWithAuth',
  'Fetch.continueResponse',
  'Fetch.fulfillRequest',
  'Fetch.failRequest',
  'Debugger.resume',
  'Debugger.stepOver',
  'Debugger.stepInto',
  'Debugger.stepOut',
  'Debugger.evaluateOnCallFrame',
  'Page.handleJavaScriptDialog',
  'Runtime.getProperties',
  'Runtime.terminateExecution',
];

for (const method of bypassMethods) {
  test(`${method} bypasses the queue for the owner and refuses a non-owner`, async () => {
    const executor = new SpaceExecutor({ gate: checkOwner });
    const active = Promise.withResolvers<void>();
    const first = executor.enqueue({ agent: owner, run: () => active.promise });
    const firstSettled = observeSettlement(first);
    await nextTurn();

    const allowed = executor.enqueue({ agent: owner, method, run: () => method });
    const denied = executor.enqueue({
      agent: otherAgent,
      method,
      run: () => assert.fail('A command from a non-owner reached the browser'),
    });
    const allowedSettled = observeSettlement(allowed);
    const deniedSettled = observeSettlement(denied);

    await nextTurn();
    assert.equal(allowedSettled(), true);
    assert.equal(deniedSettled(), true);
    assert.equal(await allowed, method);
    await assert.rejects(denied, { code: notOwner.code, message: notOwner.message });
    assert.equal(firstSettled(), false);

    active.resolve();
    await first;
  });
}

test('CDP methods outside the bypass list wait behind the running command', async () => {
  const executor = new SpaceExecutor({ gate: checkOwner });
  const active = Promise.withResolvers<void>();
  const first = executor.enqueue({ agent: owner, run: () => active.promise });
  const methods = ['Fetch.enable', 'Debugger.pause', 'Page.navigate', 'Runtime.evaluate'];
  const started: string[] = [];
  const commands = methods.map((method) => executor.enqueue({
    agent: owner,
    method,
    run: () => {
      started.push(method);
      return method;
    },
  }));

  await nextTurn();
  assert.deepEqual(started, []);

  active.resolve();
  await first;
  await Promise.all(commands);
  assert.deepEqual(started, methods);
});
