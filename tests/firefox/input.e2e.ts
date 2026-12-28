import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { SpaceSummary, TabSummary } from '../../shared/protocol.ts';
import { firefoxHarness } from './harness.ts';
import { inputSite } from './input-fixture.ts';

/** The arguments that these tools require. */
const required: Record<string, object> = {
  browser_click: { button: 'left', clickCount: 1 }, browser_press: { repeat: 1 }, browser_select: { force: false },
  browser_scroll: { dx: 0, dy: 0 },
};

async function setup(t: TestContext, path = '') {
  const site = await inputSite(t);
  const harness = await firefoxHarness(t);
  const agent = await harness.agent('Input');
  async function call<T = any>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const reply = await agent.call(name, { ...required[name], ...args });
    assert.equal(reply.isError, false, `${name} ${JSON.stringify(args)}: ${reply.text}`);
    return (reply.text.startsWith('{') ? JSON.parse(reply.text) : reply.text) as T;
  }
  async function refuses(name: string, args: Record<string, unknown>, error: RegExp) {
    const reply = await agent.call(name, { ...required[name], ...args });
    assert.equal(reply.isError, true, `${name}: ${reply.text}`);
    assert.match(reply.text, error);
    return reply.text;
  }
  const space = await call<SpaceSummary & { tabId: number }>('spaces_create', { name: 'Input', url: site.url + path });
  const { tabId } = space;
  await call('browser_navigate', { tabId, url: site.url + path });
  const snapshot = () => call<string>('browser_snapshot', { tabId, scope: 'full_page' });
  return { site, harness, agent, call, refuses, space, tabId, snapshot };
}

const refOf = (snapshot: string, pattern: RegExp) => {
  const line = snapshot.split('\n').find((each) => pattern.test(each));
  const ref = line?.match(/@\d+/)?.[0];
  assert.ok(ref, `${pattern} is not in:\n${snapshot}`);
  return ref;
};

test('browser_click clicks by ref, selector, text and point, also in frames, with real input', { timeout: 120_000 }, async (t) => {
  const { site, call, refuses, tabId, snapshot } = await setup(t);
  const first = await snapshot();
  assert.partialDeepStrictEqual(await call('browser_click', { tabId, target: refOf(first, /button "Button"/) }), { clicked: 'button#button "Button"' });
  await site.saw('top click button');
  assert.partialDeepStrictEqual(await call('browser_click', { tabId, target: '#check' }), { state: { checked: true } });
  await call('browser_click', { tabId, target: 'text=Hover me' });
  await site.saw('top click hover');
  const at = (await call<{ at: { x: number; y: number } }>('browser_click', { tabId, target: '#button' })).at;
  site.log.length = 0;
  await call('browser_click', { tabId, target: `${Math.round(at.x)},${Math.round(at.y)}` });
  await site.saw('top click button');

  await call('browser_click', { tabId, target: '#button', clickCount: 2 });
  await site.saw('top dblclick button');
  await call('browser_click', { tabId, target: '#button', button: 'right' });
  await site.saw('top contextmenu button');
  // Firefox's own menu must not be left over the page.
  site.log.length = 0;
  await call('browser_click', { tabId, target: '#hover' });
  await site.saw('top click hover');

  await call('browser_click', { tabId, target: refOf(first, /button "Inner button"/) });
  await site.saw('same click inner');
  site.log.length = 0;
  const buttons = first.split('\n').filter((line) => /button "Inner button"/.test(line)).map((line) => line.match(/@\d+/)![0]);
  assert.equal(buttons.length, 2);
  await call('browser_click', { tabId, target: buttons[1] });
  await site.saw('cross click inner');
  await call('browser_click', { tabId, target: '#disabled', force: true });

  assert.equal(site.log.filter((entry) => entry.endsWith('untrusted')).length, 0);
  await refuses('browser_click', { tabId, target: '#missing' }, /^ELEMENT_NOT_FOUND|no element/i);
  await refuses('browser_click', { tabId, target: '@9999' }, /unknown or stale/);
});

test('a click that navigates and one that opens a tab say so', { timeout: 120_000 }, async (t) => {
  const { call, refuses, tabId, space, snapshot } = await setup(t);
  const ref = refOf(await snapshot(), /button "Button"/);
  const popup = await call<{ popups?: { tabId: number }[] }>('browser_click', { tabId, target: '#popup' });
  assert.equal(popup.popups?.length, 1, JSON.stringify(popup));
  const { tabs } = await call<{ tabs: TabSummary[] }>('browser_tabs', { action: 'list', spaceId: space.spaceId });
  assert.equal(tabs.length, 2);
  await call('browser_tabs', { action: 'select', tabId });
  const receipt = await call<{ navigated?: unknown; url?: string }>('browser_click', { tabId, target: '#link' });
  assert.equal(receipt.navigated, true, JSON.stringify(receipt));
  assert.match(receipt.url!, /\/next$/);
  await refuses('browser_click', { tabId, target: ref }, /unknown or stale/);
});

test('browser_type fills fields, in frames too, and every character arrives', { timeout: 120_000 }, async (t) => {
  const { site, call, refuses, tabId, snapshot } = await setup(t);
  const text = 'Hello, Wörld! 中 🙂 [a]+{b} ~ "c"';
  assert.partialDeepStrictEqual(await call('browser_type', { tabId, target: '#field', text }), { value: text });
  assert.partialDeepStrictEqual(await call('browser_type', { tabId, target: '#field', text: 'again', clear: true }), { value: 'again' });
  assert.partialDeepStrictEqual(await call('browser_type', { tabId, text: ' and more', slowly: true }), { value: 'again and more' });
  // A field of one line takes no line break, and its form is not sent for one.
  assert.partialDeepStrictEqual(await call('browser_type', { tabId, target: '#field', text: 'one\ntwo', clear: true }), { value: 'onetwo' });
  assert.ok(!site.log.includes('top submit form'));
  await call('browser_type', { tabId, target: '#field', text: '!', submit: true });
  await site.saw('top submit form');
  assert.partialDeepStrictEqual(await call('browser_type', { tabId, target: '#area', text: 'one\ntwo' }), { value: 'one\ntwo' });
  await call('browser_type', { tabId, target: '#rich', text: 'rich\ntext' });
  assert.match(await snapshot(), /rich[\s\S]*text/);
  const secret = await call('browser_type', { tabId, target: '#secret', text: 'hunter2' });
  assert.equal(secret.value, undefined);

  const within = (await snapshot()).split('\n').filter((line) => /textbox "Within"/.test(line)).map((line) => line.match(/@\d+/)![0]);
  assert.partialDeepStrictEqual(await call('browser_type', { tabId, target: within[0], text: 'same' }), { value: 'same' });
  assert.partialDeepStrictEqual(await call('browser_type', { tabId, target: within[1], text: 'cross' }), { value: 'cross' });
  assert.equal(site.log.filter((entry) => entry.endsWith('untrusted')).length, 0);
  await refuses('browser_type', { tabId, target: '#field', text: 'a\tb' }, /^UNSUPPORTED: .*tab character/);
});

test('browser_press sends keys and chords to the page, which the Person’s shortcuts do not take', { timeout: 120_000 }, async (t) => {
  const { site, call, tabId, space } = await setup(t);
  await call('browser_type', { tabId, target: '#field', text: 'word' });
  await call('browser_press', { tabId, keys: 'ControlOrMeta+a' });
  await call('browser_press', { tabId, keys: 'Backspace' });
  assert.partialDeepStrictEqual(await call('browser_type', { tabId, text: '' }), { value: '' });
  await call('browser_press', { tabId, keys: 'Shift+b' });
  await call('browser_press', { tabId, keys: 'x', repeat: 3 });
  assert.partialDeepStrictEqual(await call('browser_type', { tabId, text: '' }), { value: 'Bxxx' });
  await call('browser_press', { tabId, keys: 'Tab' });
  await call('browser_press', { tabId, keys: 'Shift+Tab' });
  await site.saw('top keydown secret Shift+Tab');

  // The keys of the commands of browser-pact and of Firefox. The page gets them, and nothing else happens.
  for (const keys of ['Alt+Shift+K', 'Alt+Shift+O', 'Control+t', 'Control+w', 'Control+l', 'F5', 'Alt+ArrowLeft', 'Escape']) {
    await call('browser_press', { tabId, keys });
  }
  await site.saw('top keydown field Alt+Shift+K');
  await delay(1_000);
  const { spaces } = await call<{ spaces: SpaceSummary[] }>('spaces_list');
  assert.equal(spaces[0].control, 'AGENT_CONTROL');
  const { tabs } = await call<{ tabs: TabSummary[] }>('browser_tabs', { action: 'list', spaceId: space.spaceId });
  assert.deepEqual(tabs.map(({ url }) => url), [site.url]);
  assert.partialDeepStrictEqual(await call('browser_type', { tabId, target: '#field', text: '!' }), { value: 'Bxxx!' });
});

test('browser_hover, browser_scroll and browser_select', { timeout: 120_000 }, async (t) => {
  const { site, call, refuses, tabId } = await setup(t);
  assert.partialDeepStrictEqual(await call('browser_hover', { tabId, target: '#hover' }), { hovered: 'div#hover "Hover me"' });
  await site.saw('top mouseover hover');
  const inner = await call<{ scrolled: boolean; moved: { element: string }[] }>('browser_scroll', { tabId, target: '#scroller', dy: 200 });
  assert.equal(inner.scrolled, true, JSON.stringify(inner));
  assert.equal(inner.moved[0].element, 'div#scroller');
  const down = await call<{ scrolled: boolean; moved: { element: string; dy: number }[] }>('browser_scroll', { tabId, dy: 500 });
  assert.equal(down.scrolled, true, JSON.stringify(down));
  assert.equal(down.moved.at(-1)!.element, 'page');
  assert.partialDeepStrictEqual(await call('browser_select', { tabId, target: '#select', values: 'Banana' }), { selected: ['b'] });
  await refuses('browser_select', { tabId, target: '#button', values: 'x' }, /^ELEMENT_NOT_ACTIONABLE:/);
});

test('clicks, hover, scroll and select reach into frames of another origin and written ones', { timeout: 120_000 }, async (t) => {
  const { site, call, tabId, snapshot } = await setup(t);
  const first = await snapshot();
  await call('browser_click', { tabId, target: refOf(first, /button "Written button"/) });
  await site.saw('top written click true');
  await call('browser_hover', { tabId, target: '.over-cross' });
  await site.saw('cross mouseover over');
  const scrolled = await call<{ scrolled: boolean }>('browser_scroll', { tabId, target: '.list-cross', dy: 100 });
  assert.equal(scrolled.scrolled, true, JSON.stringify(scrolled));
  assert.partialDeepStrictEqual(await call('browser_select', { tabId, target: first.match(/combobox "Pick" (@\d+)/g)!.at(-1)!.split(' ').at(-1), values: 'Banana' }), { selected: ['b'] });
  await site.saw('cross change pick untrusted');
});

test('an action can wait for the text that it causes to appear', { timeout: 90_000 }, async (t) => {
  const { call, refuses, tabId, snapshot } = await setup(t);
  await call('browser_click', { tabId, target: '#later', waitForText: 'Done later' });
  assert.match(await snapshot(), /Done later/);
  await refuses('browser_click', { tabId, target: '#button', waitForText: 'Never', waitTimeoutMs: 1_000 }, /^TIMEOUT: The action ran/);
});

test('a press without its click is reported as INPUT_INTERRUPTED', { timeout: 90_000 }, async (t) => {
  const { site, refuses, tabId } = await setup(t);
  await refuses('browser_click', { tabId, target: '#vanish' }, /^INPUT_INTERRUPTED: .*(no click event|could not be confirmed)/);
  await site.saw('top mousedown vanish');
  assert.ok(!site.log.includes('top click vanish'));
  // Nor is a double click that the page took only one click of.
  await refuses('browser_click', { tabId, target: '#once', clickCount: 2 }, /^INPUT_INTERRUPTED:/);
  await site.saw('top click once');
});

test('input waits out a busy page and then arrives once', { timeout: 120_000 }, async (t) => {
  const { site, call, tabId } = await setup(t, 'busy-page');
  for (const milliseconds of [2_000, 4_000]) {
    site.log.length = 0;
    await site.busy(milliseconds);
    await call('browser_click', { tabId, target: '#button' });
    await site.saw('top click button');
    assert.equal(site.log.filter((entry) => entry === 'top click button').length, 1);
  }
  site.log.length = 0;
  await call('browser_type', { tabId, target: '#field', text: '' });
  await site.busy(3_000);
  assert.partialDeepStrictEqual(await call('browser_type', { tabId, text: 'patient' }), { value: 'patient' });
});
