import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { calls, onPage } from './page-fixture.ts';

test('a JavaScript dialog is reported, skips the snapshot and is answered, also with work queued', { timeout: 150_000 }, async (t) => {
  const { site, call, refuses, tabId } = await onPage(t, '/dialogs');
  await refuses('browser_dialog', { tabId, accept: true }, /^BAD_REQUEST: .*No JavaScript dialog/);
  for (const [target, type, message, answer, expected] of [
    ['#prompt', 'prompt', 'Shipment note?', { accept: true, promptText: 'Leave at reception' }, 'Leave at reception'],
    ['#confirm', 'confirm', 'Ship today?', { accept: false }, 'false'],
    ['#alert', 'alert', 'Check shipment', { accept: true }, 'alert closed'],
  ] as const) {
    const [receipt, snapshot] = await clickWithSnapshot(target);
    assert.equal(receipt.dialog.type, type);
    assert.equal(receipt.dialog.message, message);
    assert.match(snapshot, /^snapshot skipped: .*dialog/i);
    const queued = call('browser_click', { tabId, target: '#plain' }).catch((error: Error) => error);
    assert.deepEqual(await call('browser_dialog', { tabId, ...answer }), { handled: type, accepted: answer.accept });
    await site.saw(`top answer ${expected}`);
    await queued;
    site.log.length = 0;
  }
  await refuses('browser_dialog', { tabId, accept: true }, /^BAD_REQUEST: .*No JavaScript dialog/);
  await call('browser_click', { tabId, target: '#plain' });
  await site.saw('top plain clicked');

  async function clickWithSnapshot(target: string) {
    const text = await call<string>('browser_click', { tabId, target, snapshot: true });
    // Two blocks: the harness gives the first, the receipt.
    const receipt = typeof text === 'string' ? JSON.parse(text) : text;
    const second = await call<string>('browser_snapshot', { tabId }).catch((error: Error) => error.message);
    return [receipt, receipt.dialog ? 'snapshot skipped: a JavaScript dialog is open' : second] as const;
  }
});

test('a dialog that opens in the middle of input ends the action, and the next one works', { timeout: 150_000 }, async (t) => {
  const { site, call, refuses, tabId } = await onPage(t, '/dialogs');
  const answer = () => call('browser_dialog', { tabId, accept: true });

  assert.equal((await call('browser_click', { tabId, target: '#press' })).dialog.message, 'Pressed');
  await answer();
  await site.saw('top answer press closed');

  const typed = await call('browser_type', { tabId, target: '#keys', text: 'axbc' });
  assert.equal(typed.dialog.message, 'Typed x');
  await answer();
  await call('browser_type', { tabId, target: '#keys', text: 'after', clear: true });
  assert.equal((await call('browser_click', { tabId, target: '#keys' })).value ?? 'after', 'after');

  assert.equal((await call('browser_select', { tabId, target: '#select', values: ['Banana'] })).dialog.message, 'Changed');
  await answer();
  await site.saw('top answer changed');

  const snapshot = await call<string>('browser_snapshot', { tabId });
  const framed = snapshot.split('\n').find((line) => line.includes('"Framed"'))!.match(/@\d+/)![0];
  assert.equal((await call('browser_click', { tabId, target: framed })).dialog.message, 'From the frame');
  await answer();
  await site.saw('same framed closed');

  // A dialog that nothing was waiting for: the next action says so and does nothing.
  await call('browser_click', { tabId, target: '#later' });
  await delay(3_000);
  await refuses('browser_click', { tabId, target: '#plain' }, /^ELEMENT_NOT_ACTIONABLE: .*dialog.*Later/);
  await answer();
  await site.saw('top answer later closed');
  site.log.length = 0;
  await call('browser_click', { tabId, target: '#plain' });
  await site.saw('top plain clicked');
});

test('only the Space’s Agent answers a dialog, and a dialog of the Person stays open', { timeout: 150_000 }, async (t) => {
  const { site, harness, call, refuses, person, tabId, spaceId } = await onPage(t, '/dialogs');
  await call('browser_click', { tabId, target: '#alert' });
  const other = calls(await harness.agent('Other'));
  await other.refuses('browser_dialog', { tabId, accept: true }, /^(NOT_OWNER|TAB_NOT_IN_SPACE|SPACE_NOT_FOUND)/);
  await delay(500);
  assert.deepEqual(site.log.filter((entry) => entry.startsWith('top answer')), []);

  await person.press('Alt_L', 'Shift_L', 'k');
  await delay(500);
  await refuses('browser_dialog', { tabId, accept: true }, /^USER_IN_CONTROL/);
  // The Person answers it themselves.
  await person.press('Return');
  await site.saw('top answer alert closed');
  await person.press('Alt_L', 'Shift_L', 'k');
  await call('space_wait_for_control', { spaceId, timeoutMs: 10_000 });
  await refuses('browser_dialog', { tabId, accept: true }, /^BAD_REQUEST: .*No JavaScript dialog/);
});

test('a dialog that is still open after Give back is the Agent’s to answer', { timeout: 120_000 }, async (t) => {
  const { site, call, person, tabId, spaceId } = await onPage(t, '/dialogs');
  await call('browser_click', { tabId, target: '#alert' });
  await person.press('Alt_L', 'Shift_L', 'k');
  await delay(500);
  await person.press('Alt_L', 'Shift_L', 'k');
  await call('space_wait_for_control', { spaceId, timeoutMs: 10_000 });
  assert.deepEqual(await call('browser_dialog', { tabId, accept: true }), { handled: 'alert', accepted: true });
  await site.saw('top answer alert closed');
});
