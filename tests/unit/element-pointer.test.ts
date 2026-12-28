import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pointerDescription } from '../../extension/src/background/element-pointer.ts';
import { GiveBackNotes } from '../../extension/src/background/give-back-notes.ts';
import type { Space } from '../../extension/src/background/spaces.ts';

test('pointer descriptions mask credentials before shortening and contain only kind, label and address', () => {
  const address = 'https://person:secret@example.test/order?token=url-secret';
  const description = pointerDescription('button', `Review ${address}`, address);
  assert.deepEqual(Object.keys(description), ['kind', 'label', 'address']);
  assert.equal(description.kind, 'button');
  assert.match(description.label, /^Review https:/);
  assert.match(description.address, /token=.*redacted/);
  assert.doesNotMatch(JSON.stringify(description), /person|secret/);
});

test('a pointer-only draft and its delivered description survive worker recovery as structured data', async (t) => {
  let stored = {};
  const original = Object.getOwnPropertyDescriptor(globalThis, 'chrome');
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: { storage: { session: {
      get: async () => structuredClone(stored),
      set: async (value: object) => { stored = structuredClone(value); },
    } } },
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'chrome', original);
    else Reflect.deleteProperty(globalThis, 'chrome');
  });

  const target = { tabId: 2, frameId: 'frame', loaderId: 'document', backendNodeId: 7 };
  const description = { kind: 'button', label: 'Review', address: 'https://example.test/orders' };
  const space = { summary: { spaceId: 1, createdAt: 3 }, windowId: 4 } as Space;
  const first = new GiveBackNotes();
  const inserted = Array.from({ length: 6 }, (_, index) => ({ id: String(index), target, description }));
  for (const pointer of inserted) first.addPointer(space, pointer);
  first.removePointer(1, '0');
  await first.peek(1);

  const recovered = new GiveBackNotes();
  await recovered.restore([space]);
  assert.deepEqual(recovered.pointers(1), inserted.slice(1, 5));
  recovered.sendDraft(1);
  const [note] = await recovered.peek(1);
  assert.equal(note?.text, '');
  assert.deepEqual(note?.pointers, inserted.slice(1, 5));
  assert.deepEqual(recovered.pointers(1), []);
});
