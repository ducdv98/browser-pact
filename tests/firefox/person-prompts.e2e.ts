import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { until } from '../unit/firefox-fixture.ts';
import { onPage } from './page-fixture.ts';

const pickerOpen = () => execFileSync('xwininfo', ['-root', '-tree'], { encoding: 'utf8' }).includes('"File Upload');

test('the Person’s own file picker, dialog and leave-page warning stay theirs, outside every Space', { timeout: 150_000 }, async (t) => {
  const { site, call, person, spaceId } = await onPage(t, '/dialogs', '/mine');
  // A window of the Person's own, which opens on their home page.
  assert.deepEqual(site.log.filter((entry) => entry.startsWith('top screen ')), []);
  await person.press('Control_L', 'n');
  const [x, y] = (await site.saw('top screen ')).split(' ').slice(2).map(Number);
  const click = (dx: number, dy: number) => person.click({ x: x + dx, y: y + dy });
  const loads = () => site.log.filter((entry) => entry.startsWith('top screen ')).length;

  await click(100, 40);
  await site.saw('top picker asked');
  await until(async () => pickerOpen() || undefined, 'the file picker to open', t.signal);
  await delay(1_000);
  assert.ok(pickerOpen());
  assert.ok(!site.log.includes('top picker closed'), site.log.join('; '));
  await person.press('Escape');
  await site.saw('top picker closed');

  await click(100, 120);
  await delay(1_500);
  assert.ok(!site.log.includes('top alert answered'), site.log.join('; '));
  await person.press('Return');
  await site.saw('top alert answered');

  await person.press('F5');
  await delay(1_500);
  assert.equal(loads(), 1, 'the warning holds the page until the Person answers');
  await person.press('Escape');
  await delay(1_000);
  assert.equal(loads(), 1);
  await person.press('F5');
  await delay(1_000);
  await person.press('Return');
  await until(async () => loads() === 2 || undefined, 'the page to load again', t.signal);

  // None of it was the Agent's concern.
  const { tabs } = await call<{ tabs: { title: string }[] }>('browser_tabs', { spaceId, action: 'list' });
  assert.deepEqual(tabs.map((tab) => tab.title), ['dialogs']);
});

test('a leave-page warning holds the Agent’s navigation until the Agent answers it', { timeout: 120_000 }, async (t) => {
  const { site, call, tabId } = await onPage(t, '/mine');
  // Firefox warns only on a page that was used.
  await call('browser_click', { tabId, target: '#used' });
  const away = site.url('/dialogs');
  for (const accept of [false, true]) {
    const result = await call('browser_navigate', { tabId, url: away });
    assert.equal(result.loaded, false);
    assert.equal(result.dialog?.type, 'beforeunload', JSON.stringify(result));
    await call('browser_dialog', { tabId, accept });
    await delay(1_000);
    const page = await call<string>('browser_snapshot', { tabId });
    assert.equal(page.includes('"Alert"') && page.includes('"Leave"'), !accept, page);
  }
});
