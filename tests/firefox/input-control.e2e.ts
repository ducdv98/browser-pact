import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { SpaceSummary } from '../../shared/protocol.ts';
import { until } from '../unit/firefox-fixture.ts';
import { centre } from './control-fixture.ts';
import { setup } from './setup.ts';
import type { Setup } from './setup.ts';

const long = 'abcdefghij'.repeat(40);

const type = ({ agent, space }: Setup, text: string) => agent.call('browser_type', { tabId: space.tabId, text });
const click = ({ agent, space }: Setup, target: string) =>
  agent.call('browser_click', { tabId: space.tabId, target, button: 'left', clickCount: 1 });
const space = async ({ call }: Setup) => (await call<{ spaces: SpaceSummary[] }>('spaces_list')).spaces[0];
const typed = (s: Setup, length: number) => until(async () => s.site.state().value.length >= length || undefined,
  `${length} characters to arrive`, new AbortController().signal);

/** What the Person does while the Agent works, over and over, on everything but what the Agent uses. */
async function hammer(s: Setup, done: () => boolean, frame = 'top') {
  const { person, site } = s;
  const range = site.place('range', frame);
  let rounds = 0;
  for (; !done(); rounds += 1) {
    await person.click(centre(site.place('button', frame)));
    await person.click(centre(site.place('check', frame)));
    await person.press('z');
    await person.press('dead_acute');
    await person.press('e');
    for (const keys of [['Control_L', 'Shift_L', 'u'], ['e'], ['9'], ['Return']]) await person.press(...keys);
    await person.press('Tab');
    await person.press('Control_L', 'a');
    await person.click(centre(site.place('text', frame)), 3);
    await person.drag({ x: range.x + 5, y: range.y + range.height / 2 }, { x: range.x + range.width - 5, y: range.y + range.height / 2 });
    await person.wheel({ x: site.view().x + 800, y: site.view().y + 500 }, 2);
  }
  return rounds;
}

test('no click or key of the Person reaches the page while the Agent types, and all Agent keys land', { timeout: 150_000 }, async (t) => {
  // Dead keys are a key of this layout only. Text composed with one can start no matter what cancels the key.
  execFileSync('setxkbmap', ['us', 'intl']);
  t.after(() => execFileSync('setxkbmap', ['us']));
  const s = await setup(t);
  s.site.log.length = 0;
  let finished = false;
  const reply = type(s, long).finally(() => { finished = true; });
  await typed(s, 1);
  const rounds = await hammer(s, () => finished);
  assert.equal((await reply).isError, false, (await reply).text);
  assert.ok(rounds > 1, `the Person was at work for ${rounds} rounds`);
  const after = await s.site.settled();
  assert.equal(after.value, long);
  assert.equal(after.checked, 'false');
  assert.equal(after.range, '0');
  assert.equal(after.scrollY, 0);
  const counts: Record<string, number> = {};
  // A field scrolls itself as its text grows.
  for (const entry of after.log.filter((each) => each !== 'top scroll')) counts[entry] = (counts[entry] ?? 0) + 1;
  assert.deepEqual(counts, { 'top keydown': long.length, 'top input': long.length, 'top keyup': long.length });
});

test('none of the Person’s input joins the Agent’s typing in a frame of another origin', { timeout: 150_000 }, async (t) => {
  execFileSync('setxkbmap', ['us', 'intl']);
  t.after(() => execFileSync('setxkbmap', ['us']));
  const s = await setup(t);
  // The top document, the frame of the same origin and that of the other each have one field, in this order.
  const refs = [...(await s.call<string>('browser_snapshot', { tabId: s.space.tabId })).matchAll(/textbox[^@\n]*(@\d+)/g)];
  const text = long.slice(0, 200);
  s.site.log.length = 0;
  let finished = false;
  const reply = s.agent.call('browser_type', { tabId: s.space.tabId, target: refs[2][1], text }).finally(() => { finished = true; });
  await until(async () => s.site.log.includes('cross input') || undefined, 'the typing to reach the frame', t.signal);
  const rounds = await hammer(s, () => finished, 'cross');
  const { isError, text: receipt } = await reply;
  assert.equal(isError, false, receipt);
  assert.equal(JSON.parse(receipt).value, text);
  assert.ok(rounds > 0);
  const counts: Record<string, number> = {};
  for (const entry of (await s.site.settled()).log.filter((each) => !each.endsWith(' scroll'))) counts[entry] = (counts[entry] ?? 0) + 1;
  assert.deepEqual(counts, {
    'cross mousedown': 1, 'cross mouseup': 1, 'cross click': 1,
    'cross keydown': text.length, 'cross input': text.length, 'cross keyup': text.length,
  });
});

test('the Agent’s clicks each arrive once or are reported, and no click of the Person joins them', { timeout: 150_000 }, async (t) => {
  const s = await setup(t);
  // The frames of the page have a button of the same name, so the one of the top document is taken by its ref.
  const button = (await s.call<string>('browser_snapshot', { tabId: s.space.tabId })).match(/button "Button"[^@]*(@\d+)/)![1];
  s.site.log.length = 0;
  let finished = false;
  const person = (async () => {
    while (!finished) await s.person.click(centre(s.site.place('check')));
  })();
  let landed = 0;
  for (let index = 0; index < 15; index += 1) {
    const reply = await click(s, button);
    if (!reply.isError) landed += 1;
    else assert.match(reply.text, /^INPUT_INTERRUPTED:/);
  }
  finished = true;
  await person;
  const after = await s.site.settled();
  assert.equal(after.checked, 'false');
  assert.ok(landed > 0, 'no click landed');
  assert.ok(after.log.filter((entry) => entry === 'top click').length >= landed, after.log.join());
  assert.ok(after.log.filter((entry) => entry === 'top click').length <= 15);
});

test('Take over takes effect between two steps of a long input', { timeout: 150_000 }, async (t) => {
  const s = await setup(t);
  const reply = type(s, long);
  await typed(s, 20);
  await s.person.press('Alt_L', 'Shift_L', 'k');
  const { isError, text } = await reply;
  assert.equal(isError, true, text);
  assert.match(text, /^USER_IN_CONTROL: .*Already sent to the page: \d+ of 400 keys/);
  await s.site.shield('down');
  const { value } = await s.site.settled();
  assert.ok(value.length < long.length && long.startsWith(value), value);
  await delay(500);
  assert.equal(s.site.state().value, value);
  assert.equal((await space(s)).control, 'USER_CONTROL');
});

test('Stop on the Dock takes effect between two steps of a long input', { timeout: 150_000 }, async (t) => {
  const s = await setup(t);
  const reply = type(s, long);
  await typed(s, 20);
  const { x, y, width, height } = s.site.view();
  await s.person.click({ x: x + width - 45, y: y + height - 30 });
  const { isError, text } = await reply;
  assert.equal(isError, true, text);
  assert.match(text, /^STOPPED: .*Already sent to the page: \d+ of 400 keys/);
  const { value } = await s.site.settled();
  assert.ok(value.length < long.length && long.startsWith(value), value);
  await delay(500);
  assert.equal(s.site.state().value, value);
});

test('Pause holds a long input between two steps, and Resume sends the rest', { timeout: 150_000 }, async (t) => {
  const s = await setup(t);
  const { x, y, width, height } = s.site.view();
  const text = long.slice(0, 200);
  const reply = type(s, text);
  await typed(s, 20);
  // Pause, then Resume: the same button of the Dock.
  const pause = { x: x + width - 130, y: y + height - 30 };
  await s.person.click(pause);
  await until(async () => (await space(s)).control === 'AGENT_PAUSED' || undefined, 'the Agent to be paused', t.signal);
  const { value } = await s.site.settled();
  assert.ok(value.length < text.length, value);
  await delay(1_000);
  assert.equal(s.site.state().value, value);
  await s.person.click(pause);
  assert.equal((await reply).isError, false, (await reply).text);
  assert.equal((await s.site.settled()).value, text);
});
