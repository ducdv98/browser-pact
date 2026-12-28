import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FirefoxInputGate } from '../../extension/src/background/firefox-input.ts';
import type { PermitReport } from '../../extension/src/overlay-messages.ts';
import type { InputProgress } from '../../shared/input-deadline.ts';
import { chordSteps, clickSteps, moveStep, remainingSteps, typingSteps } from '../../shared/input-steps.ts';
import { ProtocolFailure } from '../../shared/protocol-error.ts';
import type { InputDocument, InputStep } from '../../shared/protocol.ts';

const listeners = { addListener() {}, removeListener() {} };
Object.assign(globalThis, { chrome: { webNavigation: { onCommitted: listeners } } });

const report = (given: Partial<PermitReport> = {}) => ({
  seenSinceArm: 1, pressed: true, presses: 1, clicks: 1, clicked: true, refusedLate: false, humanButtons: 0, lateOverlay: false,
  pressTarget: 'button', releaseTarget: 'button', ...given,
}) as PermitReport;

/** The gate with a page that takes everything, unless a test says otherwise. */
function gate(options: { reports?: PermitReport[]; inspect?: () => Promise<unknown>; decide?: () => object } = {}) {
  const messages: string[] = [];
  const sent: { type: string; documents: InputDocument[] | undefined }[] = [];
  let inspected = 0;
  const reports = [...options.reports ?? []];
  const document = {};
  const channel = {
    frame: (_tab: number, frameId: number) => ({ frameId, document }),
    async request(_tab: number, _frame: number, message: { type: string }) {
      messages.push(message.type);
      if (message.type === 'gate-hit' || message.type === 'gate-focus') return { kind: 'page', interactive: true, tag: 'input' };
      if (message.type === 'gate-check') return { ok: true, same: true, description: 'input' };
      if (message.type === 'gate-revoke') return reports.shift() ?? report();
      return undefined;
    },
    post() {},
    dock: () => ({ pressed: false }),
    frameIds: () => [0],
    async claim() { return undefined; },
    async wait() {},
  };
  const registry = { decision: () => options.decide?.() ?? { kind: 'run' }, changed() {} };
  const input = new FirefoxInputGate(registry as never, channel as never);
  const tab = { tabId: 1, space: { summary: {} } } as never;
  return {
    messages, sent,
    get inspected() { return inspected; },
    run(steps: InputStep[], progress: InputProgress = { dispatched: 0, confirmed: 0, total: steps.length }) {
      const documents = [{ frameId: '0', loaderId: 'token' }];
      return input.batch({} as never, tab, { tabId: 1, steps, documents }, new AbortController().signal, progress,
        async (step, _frame, given) => { sent.push({ type: step.type, documents: given }); },
        async () => { inspected += 1; await options.inspect?.(); });
    },
  };
}

test('every press of a multi-click has to arrive', async () => {
  for (const lost of [{ presses: 1, clicks: 1 }, { presses: 2, clicks: 1 }]) {
    await assert.rejects(gate({ reports: [report(lost)] }).run(clickSteps({ x: 1, y: 1 }, 'left', 2, false, undefined)),
      { code: 'INPUT_INTERRUPTED' });
  }
  await assert.rejects(gate({ reports: [report({ presses: 2, clicks: 0 })] }).run(clickSteps({ x: 1, y: 1 }, 'right', 3, false, undefined)),
    { code: 'INPUT_INTERRUPTED' });
  await gate({ reports: [report({ presses: 2, clicks: 2 })] }).run(clickSteps({ x: 1, y: 1 }, 'left', 2, false, undefined));
});

test('input stays bound to its document until a press has been sent', async () => {
  const moved = gate({ reports: [report(), report({ refusedLate: true }), report()] });
  await moved.run([moveStep({ x: 1, y: 1 }), ...clickSteps({ x: 2, y: 2 }, 'left', 1, false, undefined)]);
  assert.deepEqual(moved.sent.map(({ type, documents }) => [type, !!documents]), [['move', true], ['click', true], ['click', true]]);
  const keys = gate();
  await keys.run([...chordSteps('a', 'linux'), ...chordSteps('b', 'linux')]);
  assert.deepEqual(keys.sent.map(({ documents }) => !!documents), [true, false]);
});

test('each step is sent only after the tab has been looked at again', async () => {
  let looks = 0;
  const local = gate({ inspect: async () => { if (++looks === 2) throw new ProtocolFailure({ code: 'LOCAL_FILE', message: 'local' }); } });
  await assert.rejects(local.run([...chordSteps('a', 'linux'), ...chordSteps('b', 'linux')]), { code: 'LOCAL_FILE' });
  assert.equal(local.sent.length, 1);
  assert.equal(local.inspected, 2);
});

test('a second pause notes the focus at the step that comes next', async () => {
  const paused: ReturnType<typeof gate> = gate({ decide: () => paused.sent.length ? { kind: 'wait' } : { kind: 'run' } });
  const steps = typingSteps({ text: 'ab', clear: false, slowly: false, submit: false, hasTarget: false }, 'linux', true);
  // Three steps of seven went out before the first pause, so four are left.
  await assert.rejects(paused.run(steps, { dispatched: 3, confirmed: 3, total: 7 }));
  assert.ok(paused.messages.includes('gate-mark'), paused.messages.join());
});

test('what is left after a pause keeps what its first step is', () => {
  const steps = typingSteps({ text: 'a\nb', clear: false, slowly: false, submit: false, hasTarget: false }, 'linux', true);
  const newline = steps.findIndex((step) => step.focus?.newline);
  const [next, ...others] = remainingSteps(steps, newline, true);
  assert.deepEqual(next.focus, { newline: true, resumed: true });
  assert.equal(others.length, steps.length - newline - 1);
  assert.deepEqual(remainingSteps(steps, 0, true), steps);
  const click = clickSteps({ x: 1, y: 1 }, 'left', 1, false, undefined);
  assert.deepEqual(remainingSteps([...steps, ...click], steps.length, true)[0].focus, undefined);
  // In Chrome the step is only marked as resumed.
  assert.deepEqual(remainingSteps(steps, newline, false)[0].focus, { resumed: true });
});
