import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FirefoxInputGate } from '../../extension/src/background/firefox-input.ts';
import { FirefoxDialogs } from '../../extension/src/background/firefox-observation.ts';
import type { FirefoxInput } from '../../shared/firefox-commands.ts';
import { buildDragPaths } from '../../shared/drag-paths.ts';
import { ProtocolFailure } from '../../shared/protocol-error.ts';

const listeners = { addListener() {}, removeListener() {} };
Object.assign(globalThis, { chrome: { webNavigation: { onCommitted: listeners } } });

/** A drag through the gate, where `during` acts as Firefox does while one of its steps is under way. */
function drag(during: (input: FirefoxInput, stop: AbortController, dialogs: FirefoxDialogs) => Promise<void> | void) {
  const sent: string[] = [];
  const channel = {
    frame: (_tab: number, frameId: number) => ({ frameId, document: 'document' }),
    async request(_tab: number, _frame: number, message: { type: string }) {
      if (message.type === 'gate-hit') return { kind: 'page', interactive: true, tag: 'div' };
      if (message.type === 'gate-revoke') return { seenSinceArm: 1, pressed: true, releaseTarget: 'div', refusedLate: false };
      return undefined;
    },
    post() {},
    dock: () => ({ pressed: false }),
    frameIds: () => [0],
    async claim() { return undefined; },
    async wait() {},
  };
  const dialogs = new FirefoxDialogs();
  const gate = new FirefoxInputGate({ decision: () => ({ kind: 'run' }), changed() {} } as never, channel as never);
  const stop = new AbortController();
  const steps = buildDragPaths({ x: 1, y: 1 }, { x: 100, y: 1 }).pointer;
  const done = gate.batch({} as never, { tabId: 1, space: { summary: {} } } as never, { tabId: 1, steps }, stop.signal,
    { dispatched: 0, confirmed: 0, total: steps.length },
    async (input) => {
      sent.push(input.type);
      await during(input, stop, dialogs);
    }, async () => {}, dialogs);
  return { done, sent };
}

test('Take over or Stop while the press of a drag is under way still lets the button go', async () => {
  const { done, sent } = drag((input, stop) => {
    if (input.type !== 'press') return;
    const reason = new ProtocolFailure({ code: 'USER_IN_CONTROL', message: 'Taken over.' });
    stop.abort(reason);
    throw reason;
  });
  await assert.rejects(done, /Taken over|USER_IN_CONTROL/);
  assert.deepEqual(sent, ['press', 'release-all']);
});

test('a dialog that opens during a drag still lets the button go', async () => {
  const { done, sent } = drag((input, _stop, dialogs) => {
    if (input.type !== 'move') return;
    dialogs.set(1, true);
    return new Promise<void>(() => {});
  });
  await done;
  assert.deepEqual(sent, ['press', 'move', 'release-all']);
});
