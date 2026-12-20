import assert from 'node:assert/strict';
import { test } from 'node:test';
// @ts-ignore Frame input routing is added by a later ticket.
import { toFramePoint, routeInputDocument } from '../../extension/src/background/frame-input-routing.ts';

test('uses the content box and inverts each nested frame transform', () => {
  const outer = {
    width: 200, height: 150,
    quad: [{ x: 40, y: 100 }, { x: 440, y: 100 }, { x: 440, y: 400 }, { x: 40, y: 400 }],
  };
  const inner = {
    width: 80, height: 50,
    quad: [{ x: 100, y: 30 }, { x: 100, y: 110 }, { x: 50, y: 110 }, { x: 50, y: 30 }],
  };
  const point = toFramePoint({ x: 200, y: 200 }, outer);
  assert.deepEqual(point, { x: 80, y: 50 });
  assert.deepEqual(toFramePoint(point, inner), { x: 20, y: 20 });
  assert.equal(toFramePoint({ x: 39, y: 100 }, outer), null);
});

test('keyboard follows deepest focus, but releases and touches stay with their originating documents', () => {
  const documents = [
    { documentId: 'top', focusedChild: 'child' },
    { documentId: 'child', focusedChild: 'out-of-process' },
    { documentId: 'out-of-process', sessionId: 'session-2' },
  ];
  const state = { documents, top: 'top', hit: 'child', capturedPointer: 'top', ongoingTouch: 'out-of-process' };
  assert.equal(routeInputDocument({ method: 'Input.insertText', params: { text: 'a' } }, state), 'out-of-process');
  assert.equal(routeInputDocument({ method: 'Input.dispatchMouseEvent', params: { type: 'mousePressed' } }, state), 'child');
  assert.equal(routeInputDocument({ method: 'Input.dispatchMouseEvent', params: { type: 'mouseReleased' } }, state), 'top');
  assert.equal(routeInputDocument({ method: 'Input.dispatchTouchEvent', params: { type: 'touchMove' } }, state), 'out-of-process');
});
