import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Permit, PermitReport } from '../../extension/src/overlay-messages.ts';

class Key extends Event {
  key: string;
  altKey = false;
  ctrlKey = false;
  metaKey = false;
  shiftKey: boolean;
  constructor(type: 'keydown' | 'keyup', key: string, shiftKey = false) {
    super(type);
    this.key = key;
    this.shiftKey = shiftKey;
  }
}

/** The module listens on the document as it loads. */
async function load() {
  Object.defineProperty(globalThis, 'MutationObserver', { configurable: true, value: class { observe() {} } });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {} });
  return (await import('../../extension/src/overlay-gate.ts')).createGate;
}

/** A gate in a document that had it from the start, and what it replies. */
async function gate(t: TestContext, readyState = 'loading', stroke?: NonNullable<Permit['keys']>) {
  const createGate = await load();
  const globals = {
    window: { addEventListener() {} }, document: { readyState },
    KeyboardEvent: Key, MouseEvent: class {}, PointerEvent: class {}, DragEvent: class {}, TouchEvent: class {},
  };
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { configurable: true, value });
  t.after(() => { for (const name of Object.keys(globals)) Reflect.deleteProperty(globalThis, name); });
  let reply: unknown;
  const made = createGate({
    host: {} as Element, blocker: {} as HTMLElement, overDock: () => false,
    reply: (_id, result) => { reply = result; }, claim: () => {}, humanButton: () => {},
  });
  const keys: NonNullable<Permit['keys']> = stroke ?? [
    { type: 'keydown', key: 'Shift', modifiers: 8 }, { type: 'keydown', key: 'x', modifiers: 8 },
    { type: 'keyup', key: 'x', modifiers: 8 }, { type: 'keyup', key: 'Shift', modifiers: 0 },
  ];
  return {
    ...made,
    permit: () => made.handle({ type: 'gate-permit', id: 1, permit: { kind: 'key', keys, lifetimeMs: 1_500 } }),
    revoke() {
      made.handle({ type: 'gate-revoke', id: 2 });
      return reply as PermitReport;
    },
  };
}

const shift = () => new Key('keydown', 'Shift', true);
const down = () => new Key('keydown', 'X', true);
const up = () => new Key('keyup', 'X', true);

// Firefox gives the page no key that is pressed while a Person's text is being composed.
test('a key step whose key never came while the Person composed counts as not delivered', async (t) => {
  await t.test('only the release came', async (t) => {
    const made = await gate(t);
    made.permit();
    made.admits(shift());
    made.noteComposed();
    assert.equal(made.admits(up()), true);
    assert.equal(made.revoke().refusedLate, true);
  });
  await t.test('nothing came, and the text was composed just before the step', async (t) => {
    const made = await gate(t);
    made.noteComposed();
    made.permit();
    assert.equal(made.revoke().refusedLate, true);
  });
  await t.test('the key came', async (t) => {
    const made = await gate(t);
    made.permit();
    made.noteComposed();
    made.admits(shift());
    assert.equal(made.admits(down()), true);
    assert.equal(made.revoke().refusedLate, false);
  });
  await t.test('nothing was composed, so the browser itself may have taken the key', async (t) => {
    const made = await gate(t);
    made.permit();
    assert.equal(made.revoke().refusedLate, false);
  });
  await t.test('the page may have had the key before the overlay was there', async (t) => {
    const made = await gate(t, 'complete');
    made.noteComposed();
    made.permit();
    assert.equal(made.revoke().refusedLate, false);
  });
  await t.test('the browser may keep a shortcut or a function key, which must not go again', async (t) => {
    for (const [key, modifiers] of [['t', 2], ['t', 4], ['d', 1], ['F6', 0]] as const) {
      const made = await gate(t, 'loading', [{ type: 'keydown', key, modifiers }, { type: 'keyup', key, modifiers }]);
      made.noteComposed();
      made.permit();
      assert.equal(made.revoke().refusedLate, false, `${key} ${modifiers}`);
    }
  });
});
