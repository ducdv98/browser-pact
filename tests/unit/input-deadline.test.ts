import assert from 'node:assert/strict';
import { test } from 'node:test';
// @ts-ignore Input deadline accounting is added by a later ticket.
import { askTimeoutMs, createInputDeadline, inputOutcome, permitHasTime } from '../../shared/input-deadline.ts';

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
