import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import type { BrokerClient } from '../../mcp/broker-client.ts';
import { Engine } from '../../mcp/engine.ts';
// @ts-ignore Selector error construction is added by a later ticket.
import { ambiguousTarget, coveredTarget, removedTarget, staleRef, unsupportedSelector } from '../../mcp/selector-errors.ts';

test('uses the specified recovery messages verbatim', () => {
  const stale = staleRef('@12');
  assert.equal(stale.code, 'ELEMENT_NOT_FOUND');
  assert.equal(stale.message,
    'Ref @12 is unknown or stale (the page navigated or a newer snapshot replaced it). Take a new browser_snapshot.');
  const removed = removedTarget();
  assert.equal(removed.code, 'ELEMENT_NOT_FOUND');
  assert.equal(removed.message,
    'The element is no longer in the page (it was removed or re-rendered, so this ref is stale). Take a new browser_snapshot.');
  const covered = coveredTarget('div#cover');
  assert.equal(covered.code, 'ELEMENT_NOT_ACTIONABLE');
  assert.equal(covered.message,
    'The element is covered by div#cover at its center. Close the covering element or pass force:true.');
});

test('reports the total but shows only the first five candidates and safe names', () => {
  const { code, message } = ambiguousTarget('.match', [
    { role: 'textbox', ariaLabel: 'Secret aria label', text: 'Secret field value', field: true },
    { role: 'textbox', ariaLabel: 'Secret password label', field: true, password: true },
    { role: 'button', text: 'Secret descendant value', containsField: true },
    { role: 'button', text: 'Ship order' },
    { role: 'link', ariaLabel: 'Order history' },
    { role: 'heading', text: 'Sixth candidate' },
  ]);
  assert.equal(code, 'ELEMENT_AMBIGUOUS');
  assert.match(message, /^\.match matched 6 elements; make it unique/);
  assert.match(message, /textbox/);
  assert.match(message, /button.*Ship order/);
  assert.match(message, /link.*Order history/);
  assert.doesNotMatch(message, /Secret|Sixth candidate/);
});

test('gives a supported-target hint for unsupported syntax', () => {
  for (const selector of ['button >> nth=1', 'nth=1', ':has-text("Save")', ':text("Save")', 'button:visible', '//button']) {
    const error = unsupportedSelector(selector);
    assert.equal(error.code, 'BAD_REQUEST', selector);
    assert.match(error.message, /text=|xpath=|css=|browser_snapshot/, selector);
  }
});

test('an object found in a frame is used only in the process that the frame was listed in', async () => {
  const search = (frameSession: string | null | undefined, sessionId?: string) => {
    const broker = Object.assign(new EventEmitter(), {
      request: async () => ({ result: { objectId: '0.1.1' }, ...(frameSession === undefined ? {} : { frameSession }) }),
    });
    return new Engine(broker as unknown as BrokerClient).evaluate(1, 'find()', { frameId: 'frame', sessionId, byValue: false });
  };
  const found = { objectId: '0.1.1' };
  assert.deepEqual(await search(null), found);
  assert.deepEqual(await search('child', 'child'), found);
  for (const [now, listed] of [['child', undefined], [null, 'child'], ['other', 'child']] as const) {
    await assert.rejects(search(now, listed), { code: 'CDP_ERROR', message: /moved to another process/ });
  }
  // An older extension does not say which process it was.
  assert.deepEqual(await search(undefined), found);
  assert.deepEqual(await search(undefined, 'child'), found);
});
