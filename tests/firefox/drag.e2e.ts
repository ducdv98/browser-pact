import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { dragSource, onPage } from './page-fixture.ts';

test('browser_drag drags with the pointer, in the page and in frames', { timeout: 150_000 }, async (t) => {
  const { site, call, refuses, tabId } = await onPage(t, '/drag');
  assert.partialDeepStrictEqual(await call('browser_drag', { tabId, from: '#handle', to: '#target' }),
    { dragged: 'div#handle.box "Handle"', kind: 'pointer' });
  await site.saw('top up on target after moves');

  const snapshot = await call<string>('browser_snapshot', { tabId, scope: 'full_page' });
  const refs = (name: string) => snapshot.split('\n').filter((line) => line.includes(name)).map((line) => line.match(/@\d+/)?.[0]);
  const [sameFrom, crossFrom] = refs('From');
  const [sameTo, crossTo] = refs('To');
  assert.ok(sameFrom && crossFrom && sameTo && crossTo, snapshot);
  await call('browser_drag', { tabId, from: sameFrom, to: sameTo });
  await site.saw('same dropped on to');
  await call('browser_drag', { tabId, from: crossFrom, to: crossTo });
  await site.saw('cross dropped on to');
  await refuses('browser_drag', { tabId, from: '#handle', to: sameTo }, /^ELEMENT_NOT_ACTIONABLE: .*frame/i);
  await refuses('browser_drag', { tabId, from: crossFrom, to: '#target' }, /^ELEMENT_NOT_ACTIONABLE: .*frame/i);
});

test('a native HTML5 drag, which Firefox cannot finish, is refused and nothing is dropped', { timeout: 150_000 }, async (t) => {
  const { site, call, refuses, tabId } = await onPage(t, '/drag');
  site.log.length = 0;
  await refuses('browser_drag', { tabId, from: '#native', to: '#zone' }, /^UNSUPPORTED: .*Firefox cannot finish a native HTML5 drag.*Nothing was done/is);
  await delay(300);
  assert.deepEqual(site.log, []);
  // A picture starts a drag of Firefox's own, which shows only once the pointer moves.
  await refuses('browser_drag', { tabId, from: '#picture', to: '#zone' }, /^UNSUPPORTED: .*native.*drag.*nothing was dropped/is);
  await site.saw('top dragstart picture');
  await delay(500);
  assert.deepEqual(drops(site.log), []);
  await call('browser_drag', { tabId, from: '#handle', to: '#target' });
  await site.saw('top up on target after moves');
});

async function screenOf(site: Awaited<ReturnType<typeof onPage>>['site']) {
  const [x, y] = (await site.saw('top screen ')).split(' ').slice(2).map(Number);
  return (dx: number, dy: number) => ({ x: x + dx, y: y + dy });
}

/** The Person presses on the other program's window and carries the drag over the page. */
async function carry(person: Awaited<ReturnType<typeof onPage>>['person'], from: { x: number; y: number }, to: { x: number; y: number }) {
  // The other program takes a moment to be ready after a drag that was refused.
  await delay(600);
  await person.move(from);
  await person.send('down 1');
  for (let step = 1; step <= 10; step++) {
    await person.move({ x: from.x + (to.x - from.x) * step / 10, y: from.y + (to.y - from.y) * step / 10 });
  }
  await person.move({ x: to.x + 2, y: to.y + 2 });
  await delay(200);
}

const drops = (log: string[]) => log.filter((entry) => entry.startsWith('top drop'));

async function dragSetup(t: TestContext) {
  const context = await onPage(t, '/drag');
  const at = await screenOf(context.site);
  const source = await dragSource(t, 900, 600);
  return { ...context, at, source };
}

test('a native drag of the Person cannot drop on the page while the Agent has control', { timeout: 150_000 }, async (t) => {
  const { site, call, person, at, source, tabId, spaceId } = await dragSetup(t);
  const places = [at(345, 125), at(400, 210), at(65, 45)];
  let count = 0;
  for (const place of places) {
    await carry(person, source.at, place);
    await person.send('up 1');
    assert.equal(await source.ended(++count), 'end none');
  }
  assert.deepEqual(drops(site.log), []);
  assert.equal((await call('browser_click', { tabId, target: '#area' })).value ?? '', '');

  // The same drag drops once the Person has taken over, so it was a real one.
  // The keys go to the window that has the focus, which the last drag gave to the other program.
  await person.click(at(600, 60));
  await person.press('Alt_L', 'Shift_L', 'k');
  await delay(500);
  assert.equal((await call('spaces_list')).spaces[0].control, 'USER_CONTROL');
  // Another window of the other program, because Firefox can have come in front of the first.
  const again = await dragSource(t, 900, 600);
  await carry(person, again.at, places[0]);
  await person.send('up 1');
  await site.saw('top drop zone PERSON');
  assert.equal(await again.ended(1) === 'end none', false);
  await person.press('Alt_L', 'Shift_L', 'k');
  await call('space_wait_for_control', { spaceId, timeoutMs: 10_000 });
});

test('a native drag of the Person cannot drop on the page while the Agent drags', { timeout: 150_000 }, async (t) => {
  const { site, agent, person, at, source, tabId, call } = await dragSetup(t);
  const drag = () => agent.call('browser_drag', { tabId, from: '#handle', to: '#target' });

  // The Person's drag is held over the page from before the Agent's drag until after it.
  await carry(person, source.at, at(345, 125));
  const held = await drag();
  await person.move(at(350, 130));
  await person.send('up 1');
  assert.equal(await source.ended(1), 'end none');
  assert.deepEqual(drops(site.log), []);
  // The Agent's own drag does not go through while the Person holds theirs, and says so.
  assert.equal(held.isError, true, held.text);
  assert.match(held.text, /^INPUT_INTERRUPTED/);

  // The Person starts and drops theirs in the middle of the Agent's drag.
  await call('browser_click', { tabId, target: '#target' });
  site.log.length = 0;
  const running = drag();
  await site.saw('top down');
  await carry(person, source.at, at(345, 125));
  await person.send('up 1');
  assert.equal(await source.ended(2), 'end none');
  const result = await running;
  assert.deepEqual(drops(site.log), [], result.text);

  await call('browser_drag', { tabId, from: '#handle', to: '#target' });
});

test('a dialog that opens during a drag does not leave the button held', { timeout: 120_000 }, async (t) => {
  const { site, call, tabId } = await onPage(t, '/drag');
  assert.equal((await call('browser_drag', { tabId, from: '#snag', to: '#target' })).dialog?.message, 'Mid drag');
  await call('browser_dialog', { tabId, accept: true });
  await delay(1_000);
  await call('browser_hover', { tabId, target: '#probe' });
  assert.equal(await site.saw('top buttons '), 'top buttons 0');
});
