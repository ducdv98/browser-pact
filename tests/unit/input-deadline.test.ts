import assert from 'node:assert/strict';
import { test } from 'node:test';
// @ts-ignore Input deadline accounting is added by a later ticket.
import { askTimeoutMs, createInputDeadline, inputDeadlineMs, inputOutcome, permitHasTime } from '../../shared/input-deadline.ts';
import { ProtocolFailure } from '../../shared/protocol-error.ts';
import type { ErrorCode, InputStep, JsonObject } from '../../shared/protocol.ts';
import type { BrokerClient } from '../../mcp/broker-client.ts';
import { buildDragPaths } from '../../shared/drag-paths.ts';
import { Engine } from '../../mcp/engine.ts';
import { ToolCall } from '../../mcp/tool-call.ts';

test('the timer and dispatch share the expired state', () => {
  let now = 1_000;
  const deadline = createInputDeadline(500, () => now);
  assert.equal(deadline.expired, false);
  assert.equal(deadline.remainingMs(), 500);
  now = 1_499;
  assert.equal(deadline.remainingMs(), 1);
  deadline.expire();
  assert.equal(deadline.expired, true);
  assert.equal(deadline.remainingMs(), 0);
});

test('the deadline of an input grows with its steps, and leaves the queue time to end it', () => {
  assert.equal(inputDeadlineMs(1), 10_100);
  // 237 slow keys on a computer that takes 117 ms for each, as hosted macOS did.
  const keys = 237;
  assert.ok(inputDeadlineMs(keys * 2, keys) > keys * 117 * 1.5);
  assert.equal(inputDeadlineMs(5_000, 2_500), 297_000);
});

test('the input outcome depends on dispatch and confirmation, including late gate restore', () => {
  for (const [progress, code, dispatched] of [
    [{ dispatched: 0, confirmed: 0, total: 3, expired: true }, 'TIMEOUT', 0],
    [{ dispatched: 1, confirmed: 1, total: 3, expired: true }, 'INPUT_INTERRUPTED', 1],
    [{ dispatched: 3, confirmed: 2, total: 3, expired: true }, 'INPUT_INTERRUPTED', 3],
    [{ dispatched: 2, confirmed: 1, total: 3, error: { code: 'DEBUGGER_DETACHED', message: 'Detached.' } }, 'INPUT_INTERRUPTED', 2],
    [{ dispatched: 2, confirmed: 2, total: 3, error: { code: 'TIMEOUT', message: 'The input permit expired.' } }, 'INPUT_INTERRUPTED', 2],
    [{ dispatched: 0, confirmed: 0, total: 3, error: { code: 'TIMEOUT', message: 'The input permit expired.' } }, 'TIMEOUT', 0],
    [{ dispatched: 1, confirmed: 1, total: 3, error: { code: 'USER_IN_CONTROL', message: 'The person took over.' } }, 'USER_IN_CONTROL', 1],
    [{ dispatched: 0, confirmed: 0, total: 3, error: { code: 'ELEMENT_NOT_ACTIONABLE', message: 'Focus moved.' } }, 'ELEMENT_NOT_ACTIONABLE', 0],
  ] as const) {
    const result = inputOutcome(progress);
    assert.equal(result.ok, false);
    assert.equal(result.error.code, code);
    if (code !== 'TIMEOUT') assert.equal(result.error.data.dispatched, dispatched);
    if (code === 'TIMEOUT') assert.match(result.error.message, /safe to retry/i);
    if (code === 'INPUT_INTERRUPTED') assert.match(result.error.message, /check.*page.*retry/i);
  }
  assert.deepEqual(inputOutcome({ dispatched: 3, confirmed: 3, total: 3, expired: true }), { ok: true });
});

test('an input refused for another document says that nothing was sent, or how much was', () => {
  const error = { code: 'PAGE_NAVIGATED', message: 'The page navigated.' } as const;
  const none = inputOutcome({ dispatched: 0, confirmed: 0, total: 3, error });
  assert.ok(!none.ok);
  assert.equal(none.error.code, 'PAGE_NAVIGATED');
  assert.match(none.error.message, /Nothing was dispatched.*browser_snapshot/);
  const some = inputOutcome({ dispatched: 1, confirmed: 1, total: 3, error });
  assert.ok(!some.ok);
  assert.equal(some.error.code, 'INPUT_INTERRUPTED');
});

test('admits a permit at 100 ms remaining and refuses it at 99 ms', () => {
  assert.equal(permitHasTime(1_500, 1_400), true);
  assert.equal(permitHasTime(1_500, 1_401), false);
});

test('an unanswered request is asked again for about 3 s and never waits past the deadline', () => {
  assert.equal(askTimeoutMs(0, 400, 10_000), 400);
  assert.equal(askTimeoutMs(2_600, 400, 10_000), 400);
  assert.equal(askTimeoutMs(2_601, 400, 10_000), 0);
  assert.equal(askTimeoutMs(400, 400, 150), 150);
  assert.equal(askTimeoutMs(0, 900, 0), 0);
  assert.equal(askTimeoutMs(0, 900, -5), 0);
});

const key = (type: string): InputStep => ({ method: 'Input.dispatchKeyEvent', params: { type, key: 'a' } });
const mouse = (type: string): InputStep => ({ method: 'Input.dispatchMouseEvent', params: { type, x: 1, y: 1 } });
const click = [mouse('mouseMoved'), mouse('mousePressed'), mouse('mouseReleased')];

/** A call whose bursts sent this many of their steps before it failed. */
async function failedCall(code: ErrorCode, bursts: [InputStep[], number][], data: JsonObject = {}) {
  const call = new ToolCall();
  for (const [steps, dispatched] of bursts) call.input(steps, Promise.resolve()).dispatched = dispatched;
  const message = code === 'TIMEOUT' ? 'Late. Nothing was dispatched. It is safe to retry.' : 'Chrome dropped the input.';
  const error = await call.told(new ProtocolFailure({ code, message, data: { dispatched: bursts.at(-1)![1], ...data } }));
  assert.ok(error instanceof ProtocolFailure);
  return error;
}

test('a timeout after an earlier burst of the same call does not promise that nothing was sent', async () => {
  const alone = await failedCall('TIMEOUT', [[click, 0]]);
  assert.equal(alone.code, 'TIMEOUT');
  assert.match(alone.message, /safe to retry/);
  // The pointer moves again with the next try.
  assert.equal((await failedCall('TIMEOUT', [[click, 1], [click, 0]])).code, 'TIMEOUT');
  const later = await failedCall('TIMEOUT', [[click, 3], [[key('keyDown'), key('keyUp')], 0]]);
  assert.equal(later.code, 'INPUT_INTERRUPTED');
  assert.match(later.message, /1 of 1 clicks, 0 of 1 keys\. Check the page/);
  assert.doesNotMatch(later.message, /safe to retry|Nothing was dispatched/);
});

test('blocked input is safe to retry only if nothing but pointer moves went out before it', async () => {
  const typing = [key('keyDown'), key('keyUp')];
  for (const [bursts, retry] of [
    [[[click, 2]], true], [[[typing, 1]], true], [[[click, 3], [typing, 1]], false], [[[[...typing, ...typing], 3]], false],
  ] as [[InputStep[], number][], boolean][]) {
    const { code, message } = await failedCall('INPUT_BLOCKED', bursts);
    assert.equal(code, 'INPUT_BLOCKED');
    assert.match(message, /hand off/i);
    assert.equal(/check the page before retrying/.test(message), !retry, JSON.stringify(bursts));
  }
});

test('input that nobody answered for is not reported as a timeout, which would be safe to retry', async () => {
  const lost = new ProtocolFailure({ code: 'TIMEOUT', message: 'The Broker did not reply before the deadline.', data: { noReply: true } });
  const engine = new Engine({ on() { /* no events */ }, request: () => Promise.reject(lost) } as unknown as BrokerClient);
  await assert.rejects(engine.inputBatch(1, click), (error: ProtocolFailure) => {
    assert.equal(error.code, 'INPUT_INTERRUPTED');
    assert.match(error.message, /Check the page before you retry/);
    return true;
  });
});

test('after a lost connection the Agent hears that input can have gone out, unless none was sent', async () => {
  const lost = new ProtocolFailure({ code: 'EXTENSION_NOT_CONNECTED', message: 'Lost.' });
  const unknown = 'More of the last input can have gone out. Check the page before you go on.';
  const told = async (failures: ProtocolFailure[], ended?: ProtocolFailure) => {
    const call = new ToolCall();
    if (ended) call.end(ended);
    const broker = {
      on() { /* no events */ }, toolCall: call,
      request: async () => { const error = failures.shift(); if (error) throw error; return { dispatched: click.length }; },
    };
    const engine = new Engine(broker as unknown as BrokerClient);
    let error: unknown;
    while (!error) await engine.inputBatch(1, click).catch((cause) => { error = cause; });
    return (await call.told(error) as Error).message;
  };
  assert.equal(await told([lost]), `Lost. ${unknown}`);
  assert.equal(await told([undefined as never, lost]), `Lost. Already sent to the page: 1 of 1 clicks, 0 of 1 clicks. ${unknown}`);
  const none = 'No click, key or text was sent to the page.';
  assert.equal(await told([new ProtocolFailure({ code: 'TAB_CLOSED', message: 'Closed.', data: { dispatched: 0 } })]), `Closed. ${none}`);
  // The call ended before this input, so the count in its error belongs to another one.
  assert.equal(await told([], new ProtocolFailure({ code: 'STOPPED', message: 'Stopped.', data: { dispatched: 3 } })), `Stopped. ${none}`);
});

test('an ended call counts a click or a drag once it is finished, and a drag as a drag', async () => {
  const stopped = new ProtocolFailure({ code: 'STOPPED', message: 'Stopped.' });
  const { pointer, native } = buildDragPaths({ x: 1, y: 1 }, { x: 90, y: 90 });
  const drag = [...pointer, ...native];
  const doubleClick = [...click, ...click.slice(1)];
  for (const [steps, dispatched, dragged, words] of [
    [click, 1, false, 'No click, key or text was sent to the page.'],
    [click, 2, false, 'Already sent to the page: 0 of 1 clicks (1 begun, not finished). Check the page before you go on.'],
    [click, 3, false, 'Already sent to the page: 1 of 1 clicks. Check the page before you go on.'],
    [doubleClick, 4, false, 'Already sent to the page: 1 of 2 clicks (1 begun, not finished). Check the page before you go on.'],
    [drag, 5, false, 'Already sent to the page: 0 of 1 drags (1 begun, not finished). Check the page before you go on.'],
    // Chrome's own drag needs fewer steps.
    [drag, 7, true, 'Already sent to the page: 1 of 1 drags. Check the page before you go on.'],
  ] as const) {
    const call = new ToolCall();
    Object.assign(call.input([...steps], Promise.resolve()), { dispatched, dragged });
    assert.equal((await call.told(stopped) as Error).message, `Stopped. ${words}`);
  }
});
