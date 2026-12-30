import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { SpaceSummary } from '../../shared/protocol.ts';
import { until } from '../unit/firefox-fixture.ts';
import { setup } from './scripts-fixture.ts';

test('browser_evaluate runs an expression or statements and returns values as in Chrome', { timeout: 120_000 }, async (t) => {
  const s = await setup(t);
  const { evaluate, call, refuses, tabId } = s;
  assert.equal(await evaluate('1 + 1'), 2);
  assert.deepEqual(await evaluate('({ a: [1, "x"], b: null })'), { a: [1, 'x'], b: null });
  assert.deepEqual(await evaluate('{ a: 1 }'), { a: 1 });
  assert.equal(await evaluate('document.querySelector("#greeting").textContent'), 'Hello there');
  // Statements give the value of the last one, with top-level await too.
  assert.equal(await evaluate('const a = 2; a * 3'), 6);
  assert.equal(await evaluate('var list = [];\nfor (const n of [1, 2]) { list.push(n); }\nlist.length;'), 2);
  assert.equal(await evaluate('await Promise.resolve(5)'), 5);
  assert.equal(await evaluate('const reply = await fetch("/data"); // one; two\nawait reply.text()'), 'from the server');
  assert.equal(await evaluate('Promise.resolve("later")'), 'later');
  assert.deepEqual(await evaluate('Promise.resolve("later")', { awaitPromise: false }), {});
  for (const [expression, value] of [['0 / 0', 'NaN'], ['-0', '-0'], ['1 / 0', 'Infinity'], ['10n', '10n'],
    ['undefined', null], ['({ n: NaN })', { n: null }]] as const) {
    assert.deepEqual(await evaluate(expression), value, expression);
  }
  const thrown = await evaluate<{ exceptionDetails: { text: string; exception: { description: string } } }>(
    'throw new TypeError("boom")');
  assert.equal(thrown.exceptionDetails.text, 'Uncaught');
  assert.match(thrown.exceptionDetails.exception.description, /^TypeError: boom/);
  const broken = await evaluate<{ exceptionDetails: { exception: { description: string } } }>('const = 1');
  assert.match(broken.exceptionDetails.exception.description, /^SyntaxError:/);

  // The script sees the document, not the page's own globals.
  assert.equal(await evaluate('typeof window.appState'), 'undefined');
  assert.equal(await evaluate('window.wrappedJSObject.appState.user'), 'ann');

  const file = join(s.harness.stateFolder, 'captures', 'script.js');
  await mkdir(join(s.harness.stateFolder, 'captures'), { recursive: true });
  await writeFile(file, 'const title = document.title;\ntitle.toUpperCase()');
  assert.equal(await call('browser_evaluate', { tabId, file }), 'SCRIPTS');
  await refuses('browser_evaluate', { tabId, file, expression: '1' }, /^BAD_REQUEST:/);
  await refuses('browser_evaluate', { tabId }, /^BAD_REQUEST:/);

  const { frames } = await call<{ frames: { frameId: string; url: string }[] }>('browser_frames', { tabId });
  const cross = frames.find(({ url }) => url.includes('name=cross'))!;
  assert.equal(await evaluate('document.querySelector("#greeting").textContent', { frameId: cross.frameId }), 'In the cross frame');
  await refuses('browser_evaluate', { tabId, expression: 'await new Promise(() => {})', timeoutMs: 500 }, /^TIMEOUT:/);
  assert.equal(await evaluate('2'), 2);
});

test('A script reaches only tabs of the Agent’s Space', { timeout: 120_000 }, async (t) => {
  const s = await setup(t);
  const other = await s.harness.agent('Other');
  const theirs = await other.call('spaces_create', { name: 'Theirs', url: s.site.url });
  assert.equal(theirs.isError, false, theirs.text);
  const { tabId: theirTab } = JSON.parse(theirs.text) as SpaceSummary & { tabId: number };
  await other.call('browser_navigate', { tabId: theirTab, url: s.site.url });
  const { frames } = JSON.parse((await other.call('browser_frames', { tabId: theirTab })).text);

  for (const [name, args] of [
    ['browser_evaluate', { expression: 'document.title' }],
    ['browser_wait', { selector: '#greeting' }],
    ['browser_run', { script: 'return await evaluate("document.title")' }],
    ['browser_report', { action: 'start', title: 'Not mine' }],
  ] as const) {
    await s.refuses(name, { tabId: theirTab, ...args }, /^(NOT_OWNER|TAB_NOT_IN_SPACE|TAB_NOT_MANAGED):/);
  }
  // Nor through a frame of that tab.
  await s.refuses('browser_evaluate', { tabId: s.tabId, expression: 'document.title', frameId: frames[0].frameId },
    /^PAGE_NAVIGATED:/);

  // A tab that the Person opened in the Space is not the Agent's until it adopts it.
  // A new window takes the focus, and with it the Person's keys.
  const front = await s.call<SpaceSummary>('spaces_create', { name: 'Front', url: s.site.url });
  const list = async () => (await s.call<{ tabs: { tabId: number; managed: boolean }[] }>('browser_tabs',
    { action: 'list', spaceId: front.spaceId })).tabs;
  await s.harness.openPersonTab(() => until(async () => (await list()).some((tab) => !tab.managed) || undefined,
    'Firefox to open the Person’s tab', t.signal));
  const unmanaged = (await list()).find((tab) => !tab.managed)!;
  await s.refuses('browser_evaluate', { tabId: unmanaged.tabId, expression: '1' }, /^TAB_NOT_MANAGED:/);
  await s.refuses('browser_run', { tabId: unmanaged.tabId, script: 'return 1' }, /^TAB_NOT_MANAGED:/);
});

test('browser_wait waits for every kind of condition, in every frame', { timeout: 120_000 }, async (t) => {
  const s = await setup(t);
  const { call, refuses, tabId } = s;
  const wait = (args: object) => call<{ waited: number; url: string; title: string }>('browser_wait', { tabId, timeoutMs: 10_000, ...args });
  assert.partialDeepStrictEqual(await wait({ selector: '#greeting', text: 'In the cross frame', load: true }),
    { url: s.site.url, title: 'scripts' });
  await wait({ selector: '#secret', state: 'attached' });
  await wait({ selector: '#secret', state: 'hidden', textGone: 'No such words' });
  assert.ok((await wait({ delayMs: 500 })).waited >= 500);
  await wait({ function: 'Promise.resolve(document.querySelectorAll("iframe").length === 2)' });

  await s.evaluate('setTimeout(() => { document.querySelector("#go").click(); }, 500)');
  await wait({ text: 'Saved', urlIncludes: '?saved', textGone: 'Hello there' });

  await s.evaluate('setTimeout(async () => { await fetch("/data"); document.title = "fetched"; }, 300)');
  await wait({ networkIdleMs: 600, function: 'document.title === "fetched"' });

  const failed = await refuses('browser_wait', { tabId, text: 'never there', selector: '#greeting', timeoutMs: 700 }, /^TIMEOUT:/);
  assert.match(failed, /text "never there" visible/);
  assert.doesNotMatch(failed, /#greeting/);

  const withSnapshot = await s.agent.call('browser_wait', { tabId, selector: '#go', snapshot: true });
  assert.equal(withSnapshot.isError, false, withSnapshot.text);
  assert.match(withSnapshot.content[1].text!, /button "Save"/);
  assert.doesNotMatch(withSnapshot.content[1].text!, /hunter2/);
});

test('browser_run drives a flow, and its results and snapshot keep passwords masked', { timeout: 120_000 }, async (t) => {
  const s = await setup(t);
  const { call, tabId, refuses } = s;
  const script = `
    await wait('#greeting');
    await fill('#name', args.name);
    await click('#go');
    await wait({ text: 'Saved ' + args.name });
    await sleep(10);
    const state = await evaluate((suffix) => document.querySelector('#greeting').textContent + suffix, '!');
    const count = await evaluate('const boxes = document.querySelectorAll("input"); boxes.length');
    return [state, count, await url(), await snapshot()];
  `;
  const result = await call<{ ok: boolean; result: [string, number, string, string]; trail: { op: string }[] }>(
    'browser_run', { tabId, script, args: { name: 'Ada' } });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.result[0], 'Saved Ada!');
  assert.equal(result.result[1], 2);
  assert.equal(result.result[2], s.site.url + '?saved');
  assert.match(result.result[3], /textbox "Name"/);
  assert.doesNotMatch(result.result[3], /hunter2/);
  assert.deepEqual(result.trail.map(({ op }) => op), ['wait', 'fill', 'click', 'wait', 'sleep', 'evaluate', 'evaluate', 'url', 'snapshot']);

  const failed = await s.agent.call('browser_run', { tabId, script: 'await evaluate("window.nothing.here")' });
  assert.match(failed.text, /"ok":false.*BAD_REQUEST.*TypeError/s);
  assert.match(failed.content[1].text!, /button "Save"/);

  // What a left-out tool would do is still refused.
  await refuses('browser_record', { tabId, action: 'start' }, /^UNSUPPORTED: .*unavailable in Firefox/);
});
