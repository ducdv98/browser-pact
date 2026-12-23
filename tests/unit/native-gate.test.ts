import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNativeGate } from '../../extension/src/background/native-gate.ts';

function gateWith(answers: Partial<Record<'open' | 'close', () => Promise<unknown>>> = {}) {
  const sent: string[] = [];
  const command = (name: 'open' | 'close') => async () => { sent.push(name); await answers[name]?.(); };
  return { sent, gate: createNativeGate({ open: command('open'), close: command('close') }) };
}

test('the gate is open while any reason is left, and Chrome is told only of changes', async () => {
  const { sent, gate } = gateWith();
  await gate.begin(false);
  await gate.want('gap', true);
  await gate.want('dock', true);
  await gate.want('gap', false);
  await gate.want('step', true);
  await gate.want('step', false);
  assert.deepEqual(sent, ['open']);
  await gate.want('dock', false);
  assert.deepEqual(sent, ['open', 'close']);
});

test('a reason from before the first command counts from then on', async () => {
  const { sent, gate } = gateWith();
  await gate.want('dock', true);
  assert.deepEqual(sent, []);
  await gate.begin(false);
  assert.deepEqual(sent, ['open']);
});

test('a slow command keeps its place, and one that no longer applies is not sent', async () => {
  const answer = Promise.withResolvers<void>();
  const { sent, gate } = gateWith({ open: () => answer.promise });
  await gate.begin(false);
  const opened = gate.want('dock', true);
  const closed = gate.want('dock', false);
  const again = gate.want('dock', true);
  await new Promise((resolve) => setTimeout(resolve));
  assert.deepEqual(sent, ['open']);
  answer.resolve();
  await Promise.all([opened, closed, again]);
  assert.deepEqual(sent, ['open']);
});

test('a command that failed is sent again, and only its own caller hears of it', async () => {
  let fail = true;
  const { sent, gate } = gateWith({ open: async () => { if (fail) throw new Error('gone'); } });
  await gate.begin(false);
  await assert.rejects(gate.want('gap', true), /gone/);
  fail = false;
  await gate.want('step', true);
  assert.deepEqual(sent, ['open', 'open']);
  await gate.want('gap', false);
  await gate.want('step', false);
  assert.deepEqual(sent, ['open', 'open', 'close']);
});

test('a close that failed is no error for the step, and is sent again', async () => {
  let fail = true;
  const { sent, gate } = gateWith({ close: async () => { if (fail) throw new Error('no answer'); } });
  await gate.begin(false);
  await gate.want('step', true);
  await gate.want('step', false);
  fail = false;
  await gate.want('gap', false);
  await gate.want('gap', false);
  assert.deepEqual(sent, ['open', 'close', 'close']);
});

test('nothing is sent after the end', async () => {
  const { sent, gate } = gateWith();
  await gate.begin(false);
  gate.end();
  await gate.want('dock', true);
  assert.deepEqual(sent, []);
});
