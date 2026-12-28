import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { until } from '../unit/firefox-fixture.ts';
import { centre } from './control-fixture.ts';
import { setup } from './setup.ts';
import type { Setup } from './setup.ts';

/** Drags the thumb of the page's own scrollbar, on the right edge, from one height in the view to another. */
async function dragScrollbar({ view }: Setup['site'], person: Setup['person'], from = 20, to = 300) {
  const { x, y, width } = view();
  await person.drag({ x: x + width - 4, y: y + from }, { x: x + width - 4, y: y + to });
}

/** Everything a Person can do to the fixture page and its frames with a mouse and keyboard. */
async function useEverything({ site, person }: Setup) {
  for (const frame of ['top', 'same', 'cross']) {
    const at = (id: string) => centre(site.place(id, frame));
    await person.click(at('button'));
    await person.click(at('check'));
    await person.click(at('field'));
    await person.type('abc');
    await person.click(at('button'), 2);
    await person.click(at('button'), 3);
    await person.press('Escape');
    await person.click(at('button'));
    await person.click(at('button'));
    await person.move(at('hover'));
    const range = site.place('range', frame);
    await person.drag({ x: range.x + 8, y: range.y + range.height / 2 }, { x: range.x + range.width - 8, y: range.y + range.height / 2 });
    const text = site.place('text', frame);
    await person.drag({ x: text.x + 2, y: text.y + 8 }, { x: text.x + 150, y: text.y + 8 });
  }
  await person.click(centre(site.place('srcdoc')));
  await person.click({ x: site.place('srcdoc').x + 20, y: site.place('srcdoc').y + 15 });
  await person.drag(centre(site.place('drag')), centre(site.place('drop')));
  await person.wheel(centre(site.place('scroller')), 3);
  const view = site.view();
  await person.wheel({ x: view.x + 250, y: view.y + view.height - 100 }, 3);
  await dragScrollbar(site, person);
  await person.press('Page_Down');
  await person.press('space');
  await person.press('End');
}

test('While the Agent drives, the Person’s clicks, keys, scrolling and drags change nothing in the page or its frames', { timeout: 120_000 }, async (t) => {
  const s = await setup(t);
  const before = await s.site.settled();
  const start = s.site.log.length;
  await useEverything(s);
  const after = await s.site.settled();
  // A resting pointer is not input, and the page can be told of it when it loads.
  assert.deepEqual(after.log.slice(start), [], 'the page heard of the Person’s input');
  const { log: _log, ...unchanged } = before;
  assert.partialDeepStrictEqual(after, unchanged);
  // Only the Person ends a Take over; until then it is the same input, so the fixture does hear it then.
  await s.person.press('Alt_L', 'Shift_L', 'k');
  await s.site.shield('down');
  await dragScrollbar(s.site, s.person);
  assert.ok((await s.site.settled()).scrollY > 0, 'the scrollbar drag does not scroll the page after Take over either');
  await dragScrollbar(s.site, s.person, 300, 0);
  assert.equal((await s.site.settled()).scrollY, 0);
  await useEverything(s);
  const taken = await s.site.settled();
  for (const frame of ['top', 'same', 'cross']) {
    for (const what of ['click', 'keydown', 'input', 'contextmenu', 'auxclick', 'selection']) {
      assert.ok(taken.log.includes(`${frame} ${what}`), `${frame} ${what} did not arrive after Take over`);
    }
  }
  for (const what of ['top inline click', 'top drop', 'top scroll', 'top wheel', 'top hover']) {
    assert.ok(taken.log.includes(what), `${what} did not arrive after Take over`);
  }
  assert.ok(taken.scrollY > 0 && taken.scrollerTop > 0, JSON.stringify(taken));
});

test('The Shield holds while the page is too busy to run anything', { timeout: 90_000 }, async (t) => {
  const s = await setup(t);
  s.site.log.length = 0;
  await s.site.busy(8_000);
  await delay(5_000);
  await s.person.click(centre(s.site.place('button')));
  await s.person.click(centre(s.site.place('check')));
  await until(async () => s.site.log.includes('top idle') || undefined, 'the page to be idle again', t.signal);
  await s.person.click(centre(s.site.place('button')));
  const after = await s.site.settled();
  assert.deepEqual(after.log.filter((entry) => !['top busy', 'top idle'].includes(entry)), []);
  assert.equal(after.checked, 'false');
});

test('Access keys of the page do nothing while the Agent drives, on the command shortcuts neither', { timeout: 90_000 }, async (t) => {
  const s = await setup(t);
  s.site.log.length = 0;
  await s.person.press('Alt_L', 'Shift_L', 'b');
  const blocked = await s.site.settled();
  assert.deepEqual(blocked.log, []);
  // It takes over, and the page's access key for the same keys does not act.
  await s.person.press('Alt_L', 'Shift_L', 'k');
  await s.site.shield('down');
  // Nor while the Person has the page, where the same keys give it back.
  await s.person.press('Alt_L', 'Shift_L', 'k');
  await s.site.shield('up');
  const after = await s.site.settled();
  assert.equal(after.checked, 'false');
  assert.ok(!after.log.some((entry) => entry.endsWith('click')), after.log.join());
});

for (const [name, keys] of [
  ['a dead key', [['dead_acute'], ['e']]],
  ['a code point', [['Control_L', 'Shift_L', 'u'], ['e'], ['9'], ['Return']]],
] as const) {
  test(`Text composed with ${name} does not reach the page while the Agent drives`, { timeout: 90_000 }, async (t) => {
    // Dead keys are a key of this layout only.
    if (name === 'a dead key') {
      execFileSync('setxkbmap', ['us', 'intl']);
      t.after(() => execFileSync('setxkbmap', ['us']));
    }
    const s = await setup(t);
    s.site.log.length = 0;
    for (const together of keys) await s.person.press(...together);
    const after = await s.site.settled();
    t.diagnostic(`${after.value} ${after.log.join()}`);
    assert.equal(after.value, '');
    assert.ok(!after.log.some((entry) => /input|composition/.test(entry)), after.log.join());
  });
}

test('The middle button, the wheel with Ctrl and the back and forward buttons do nothing while the Agent drives', { timeout: 90_000 }, async (t) => {
  const s = await setup(t);
  s.site.forget();
  await s.call('browser_navigate', { tabId: s.space.tabId, url: `${s.site.url}?second` });
  await s.site.loaded();
  await s.site.shield('up');
  await delay(500);
  s.site.log.length = 0;
  const width = s.site.view().width;
  await s.person.click(centre(s.site.place('field')), 2);
  await s.person.click(centre(s.site.place('button')), 2);
  await s.person.move(centre(s.site.place('button')));
  await s.person.zoom(2);
  const zoomed = await s.site.settled();
  assert.deepEqual(zoomed.log, []);
  assert.equal(zoomed.value, '');
  assert.equal(await s.site.width(), width, 'the page was zoomed');
  for (const button of [8, 9]) await s.person.click(centre(s.site.place('button')), button);
  await delay(1_500);
  assert.deepEqual((await s.site.settled()).log, []);
  // The back button is real: with the page free it goes back.
  await s.person.press('Alt_L', 'Shift_L', 'k');
  await s.site.shield('down');
  await s.person.click(centre(s.site.place('button')), 8);
  await until(async () => s.site.log.includes('top pageshow') || undefined, 'the back button to go back', t.signal);
  // And so is the wheel with Ctrl.
  await s.person.zoom(2);
  await until(async () => s.site.state().width < width || undefined, 'the wheel with Ctrl to zoom', t.signal);
});
