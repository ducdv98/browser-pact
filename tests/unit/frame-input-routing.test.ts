import assert from 'node:assert/strict';
import { test } from 'node:test';
// @ts-ignore Frame input routing is added by a later ticket.
import { toFramePoint, routeInputDocument } from '../../extension/src/background/frame-input-routing.ts';
import { OverlayChannel } from '../../extension/src/background/overlay-channel.ts';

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

test('maps points of a skewed frame, whose sides are not at right angles', () => {
  const skewed = { width: 100, height: 50, quad: [{ x: 10, y: 20 }, { x: 110, y: 20 }, { x: 160, y: 70 }, { x: 60, y: 70 }] };
  assert.deepEqual(toFramePoint({ x: 85, y: 45 }, skewed), { x: 50, y: 25 });
  assert.deepEqual(toFramePoint({ x: 60, y: 70 }, skewed), { x: 0, y: 50 });
  // Inside the bounding box, but beside the frame.
  assert.equal(toFramePoint({ x: 20, y: 60 }, skewed), null);
  assert.deepEqual(toFramePoint({ x: 10, y: 70 }, skewed, true), { x: -50, y: 50 });
});

test('a second finger goes to the document of the first', () => {
  const state = { documents: [], top: 'top', hit: 'child', ongoingTouch: 'top' };
  assert.equal(routeInputDocument({ method: 'Input.dispatchTouchEvent', params: { type: 'touchStart' } }, state), 'top');
  assert.equal(routeInputDocument({ method: 'Input.dispatchTouchEvent', params: { type: 'touchStart' } }, { ...state, ongoingTouch: undefined }), 'child');
});

test("a pause of an action ends with the page's timer or the worker's, whichever comes first", async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const channel = new OverlayChannel();
  const posted: { type: string; id: number; ms: number }[] = [];
  const port = { postMessage: (message: never) => posted.push(message), onDisconnect: { addListener() {} } };
  channel.register(1, 0, port as never);
  const ended: string[] = [];
  const wait = (name: string, tabId: number) => channel.wait(tabId, 25).then(() => ended.push(name));
  const byPage = wait('page', 1);
  assert.deepEqual(posted, [{ type: 'gate-wait', ms: 25, id: posted[0].id }]);
  channel.handle(1, 0, port as never, { type: 'gate-reply', id: posted[0].id });
  await byPage;
  const byWorker = [wait('silent page', 1), wait('no page', 2)];
  t.mock.timers.tick(24);
  await new Promise(setImmediate);
  assert.deepEqual(ended, ['page']);
  t.mock.timers.tick(1);
  await Promise.all(byWorker);
});

test('a frame claim that nobody takes expires, and a replaced document is not asked', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const port = () => {
    const posted: unknown[] = [];
    return { posted, postMessage: (message: unknown) => posted.push(message), onDisconnect: { addListener() {} } };
  };
  const channel = new OverlayChannel();
  const first = port();
  channel.register(1, 5, first as never);
  const claim = (nonce: string) => channel.handle(1, 5, first as never, { type: 'claimed', nonce });
  claim('taken');
  claim('forgotten');
  assert.deepEqual(await channel.claim(1, 'taken', 0), { frameId: 5, document: first });
  t.mock.timers.tick(5_000);
  assert.equal(await channel.claim(1, 'forgotten', 0), undefined);

  const second = port();
  channel.register(1, 5, second as never);
  await assert.rejects(channel.request(1, 5, { type: 'gate-seen' }, 100, undefined, first as never), { code: 'PAGE_NAVIGATED' });
  assert.deepEqual(second.posted, []);
});
