import assert from 'node:assert/strict';
import { test } from 'node:test';
// @ts-ignore Drag path construction is added by a later ticket.
import { buildDragPaths, dragCancelStep } from '../../shared/drag-paths.ts';
import type { InputStep } from '../../shared/protocol.ts';

test('builds a held-button pointer path and native continuation at the drop point', () => {
  const from = { x: 20, y: 30 };
  const to = { x: 240, y: 170 };
  const { pointer, native }: { pointer: InputStep[]; native: InputStep[] } = buildDragPaths(from, to);
  const press = pointer.findIndex((step) => step.params.type === 'mousePressed');
  assert.ok(press >= 0);
  assert.deepEqual([pointer[press].params.x, pointer[press].params.y], [from.x, from.y]);
  const moves = pointer.slice(press + 1, -1);
  assert.ok(moves.length > 1);
  assert.ok(moves.every((step) => step.drag === 'pointer' && step.params.type === 'mouseMoved' && step.params.buttons === 1));
  const release = pointer.at(-1);
  assert.ok(release);
  assert.equal(release.drag, 'pointer');
  assert.deepEqual([release.params.type, release.params.x, release.params.y], ['mouseReleased', to.x, to.y]);
  assert.deepEqual(native.map(({ method, drag, params }) => [method, drag, params.type, params.x, params.y]), [
    ['Input.dispatchDragEvent', 'native', 'dragEnter', to.x, to.y],
    ['Input.dispatchDragEvent', 'native', 'dragOver', to.x, to.y],
    ['Input.dispatchDragEvent', 'native', 'drop', to.x, to.y],
  ]);
});

test('cancels a native drag with its original data and without a drop', () => {
  const data = { items: [{ mimeType: 'text/plain', data: 'Card A' }], dragOperationsMask: 1 };
  const step = dragCancelStep({ x: 12, y: 34 }, data);
  assert.equal(step.method, 'Input.dispatchDragEvent');
  assert.deepEqual(step.params, { type: 'dragCancel', x: 12, y: 34, data });
});
