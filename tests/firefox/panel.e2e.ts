import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { SpaceSummary } from '../../shared/protocol.ts';
import { until } from '../unit/firefox-fixture.ts';
import { centre } from './control-fixture.ts';
import { setup } from './setup.ts';
import type { Setup } from './setup.ts';

/** Not an `Alt+Shift` key, on which a page's access key acts before any command of the browser. */
const SIDE_PANEL = ['Control_L', 'Alt_L', 'y'];

async function control(s: Setup, expected: SpaceSummary['control'], t: { signal: AbortSignal }) {
  await until(async () => (await s.call<{ spaces: SpaceSummary[] }>('spaces_list')).spaces[0].control === expected || undefined,
    `the Space to be ${expected}`, t.signal);
}

/** Opens the side panel with its shortcut, which narrows the page. */
async function openPanel(s: Setup, t: { signal: AbortSignal }) {
  const width = await s.site.width();
  // A new window can have the keyboard focus on the browser's own controls. A click on the page takes it there.
  await s.person.click({ x: s.site.view().x + 800, y: s.site.view().y + 200 });
  s.site.log.length = 0;
  await s.person.press(...SIDE_PANEL);
  await until(async () => s.site.state().width < width || undefined, 'the side panel to open', t.signal);
  await delay(1_000);
}

/** The texts of the reply that follows a Give back. */
async function reply(s: Setup) {
  const result = await s.agent.call('browser_tabs', { action: 'list', spaceId: s.space.spaceId });
  assert.equal(result.isError, false, result.text);
  return result.content.map(({ text }) => text ?? '').join('\n');
}

/** Gives the panel the keyboard, by a click on the Space's name at its head. Tab then leads to its first field. */
async function intoPanel(s: Setup) {
  const { x, y } = s.site.view();
  await s.person.click({ x: x + 80, y: y + 115 });
  await s.person.press('Tab');
}

const NOTE = 'signedinnow';

test('The shortcut opens the side panel, whose Give-back note reaches the Agent and not the page', { timeout: 120_000 }, async (t) => {
  const s = await setup(t);
  // The Agent's own press of the shortcut is for the page, and opens nothing.
  const width = await s.site.width();
  await s.call('browser_press', { tabId: s.space.tabId, keys: 'Control+Alt+Y', repeat: 1 });
  assert.equal(await s.site.width(), width);
  await openPanel(s, t);
  await control(s, 'AGENT_CONTROL', t);
  assert.deepEqual((await s.site.settled()).log.filter((entry) => / key| click| input/.test(entry)), []);

  await s.person.press('Alt_L', 'Shift_L', 'k');
  await control(s, 'USER_CONTROL', t);
  await delay(500);
  // The note is the first field of the panel.
  await intoPanel(s);
  s.site.log.length = 0;
  await s.person.type(NOTE);
  await delay(500);
  assert.deepEqual((await s.site.settled()).log.filter((entry) => / key| input/.test(entry)), []);
  assert.equal(s.site.state().value, '');
  await s.person.press('Alt_L', 'Shift_L', 'k');
  await control(s, 'AGENT_CONTROL', t);
  assert.match(await reply(s), new RegExp(`Give-back note from the Person:\\n${NOTE}`));
});

test('An element the Person points at arrives as a ref that the Agent can act on', { timeout: 120_000 }, async (t) => {
  const s = await setup(t);
  await openPanel(s, t);
  await s.person.press('Alt_L', 'Shift_L', 'k');
  await control(s, 'USER_CONTROL', t);
  await s.site.loaded();
  const shift = async () => {
    // The panel is at the left, so the page's places moved right by its width.
    return s.site.view().width - s.site.state().width;
  };
  const places = async (id: string, frame?: string) => {
    const { x, y } = centre(s.site.place(id, frame));
    return { x: x + await shift(), y };
  };
  // Tab leads from the note to the button that points at an element.
  async function point(id: string, frame?: string) {
    await intoPanel(s);
    await s.person.press('Tab');
    await s.person.press('Return');
    await delay(1_000);
    s.site.log.length = 0;
    await s.person.click(await places(id, frame));
    await delay(1_500);
    assert.deepEqual((await s.site.settled()).log.filter((entry) => / mouse| click/.test(entry)), [], 'the page saw no click');
  }
  await point('button');
  await point('field', 'same');
  await point('check', 'cross');
  await s.person.press('Alt_L', 'Shift_L', 'k');
  await control(s, 'AGENT_CONTROL', t);
  const text = await reply(s);
  const found = text.match(/- (@\d+) \(tab (\d+)\): button "Button" at "http:\/\/127\.0\.0\.1/);
  assert.ok(found, text);
  assert.equal(Number(found[2]), s.space.tabId);
  const refs = [...text.matchAll(/- (@\d+) \(tab \d+\): (\w+)/g)].map(([, ref, kind]) => ({ ref, kind }));
  assert.deepEqual(refs.map(({ kind }) => kind), ['button', 'input', 'input']);
  assert.match(text, /at "http:\/\/localhost:\d+\/frame\?frame=cross"/);
  // A Snapshot in between, which renumbers nothing that the note named.
  await s.call('browser_snapshot', { tabId: s.space.tabId });
  for (const [at, frame] of ['top', 'same', 'cross'].entries()) {
    s.site.log.length = 0;
    await s.call('browser_click', { tabId: s.space.tabId, target: refs[at].ref, button: 'left', clickCount: 1 });
    await until(async () => s.site.log.includes(`${frame} click`) || undefined, `the click in the ${frame} document`, t.signal);
  }
  // A ref of a document that is gone is stale, and stands for nothing else.
  await s.call('browser_navigate', { tabId: s.space.tabId, url: s.site.url + '?again' });
  await s.call('browser_snapshot', { tabId: s.space.tabId });
  const stale = await s.agent.call('browser_click', { tabId: s.space.tabId, target: refs[0].ref, button: 'left', clickCount: 1 });
  assert.equal(stale.isError, true, stale.text);
  assert.match(stale.text, /^(STALE_REF|ELEMENT_NOT_FOUND)/);
});

/** A page that does what a page can to read a note or to make one, and tells the server what it saw. */
async function hostileSite(t: TestContext) {
  const reports: string[] = [];
  const server = createServer((request, response) => {
    if (request.url!.startsWith('/seen?')) reports.push(decodeURIComponent(request.url!.slice('/seen?'.length)));
    response.writeHead(200, { 'Content-Type': 'text/html' }).end(`<title>hostile</title><button id=b>Forge</button><script>
      const seen = [];
      for (const type of ['keydown', 'keypress', 'input', 'message', 'click']) {
        addEventListener(type, (event) => { if (event.isTrusted && type !== 'message') seen.push(type + ':' + (event.key ?? '')); }, true);
      }
      setInterval(() => {
        for (const type of ['give-back-draft', 'give-back-pick', 'give-back-pointer', 'element-pick-input']) {
          postMessage({ type, text: 'forged', tabId: 1, point: { x: 1, y: 1 } }, '*');
        }
        dispatchEvent(new KeyboardEvent('keydown', { key: 'R', altKey: true, shiftKey: true }));
        b.click();
        const apis = ['chrome', 'browser'].filter((name) => globalThis[name]?.runtime || globalThis[name]?.storage);
        const stored = [Object.values(localStorage), Object.values(sessionStorage), document.cookie, window.name];
        fetch('/seen?' + encodeURIComponent(JSON.stringify([apis, stored, seen, document.documentElement.outerHTML, innerWidth])));
      }, 300);
    </script>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return { url: `http://127.0.0.1:${address.port}/`, reports };
}

test('A page can neither read the Give-back note nor make one', { timeout: 120_000 }, async (t) => {
  const s = await setup(t);
  const hostile = await hostileSite(t);
  await openPanel(s, t);
  await s.call('browser_navigate', { tabId: s.space.tabId, url: hostile.url });
  await s.person.press('Alt_L', 'Shift_L', 'k');
  await control(s, 'USER_CONTROL', t);
  await delay(500);
  await intoPanel(s);
  await s.person.type(NOTE);
  await delay(1_000);
  await s.person.press('Alt_L', 'Shift_L', 'k');
  await control(s, 'AGENT_CONTROL', t);
  await delay(1_000);
  assert.ok(hostile.reports.length > 5);
  const [apis] = JSON.parse(hostile.reports.at(-1)!);
  assert.deepEqual(apis, []);
  assert.ok(hostile.reports.every((report) => !report.includes(NOTE)), 'the page saw the note');
  // Nothing typed into the panel reached the page as keys either.
  assert.deepEqual(JSON.parse(hostile.reports.at(-1)!)[2].filter((entry: string) => /^(keydown|input):[a-z]?$/.test(entry)), []);
  const text = await reply(s);
  assert.equal(text.match(/Give-back note from the Person:/g)?.length, 1);
  assert.match(text, new RegExp(`Give-back note from the Person:\\n${NOTE}`));
  assert.doesNotMatch(text, /forged|Element pointers/);
});

test('No page access key moves the focus at the side panel shortcut while the Agent types', { timeout: 120_000 }, async (t) => {
  const s = await setup(t);
  let seen = { first: '', second: '', focused: '', entered: [] as string[], width: 0 };
  const server = createServer((request, response) => {
    if (request.url === '/frame') {
      response.writeHead(200, { 'Content-Type': 'text/html' })
        .end(`<input accesskey=r onfocus="parent.postMessage('frame r', '*')"><input accesskey=y onfocus="parent.postMessage('frame y', '*')">`);
      return;
    }
    if (request.url!.startsWith('/seen?')) seen = JSON.parse(decodeURIComponent(request.url!.slice('/seen?'.length)));
    response.writeHead(200, { 'Content-Type': 'text/html' }).end(`<title>keys</title><input id=first><input id=second accesskey=r>
      <button id=third accesskey=R onclick="entered.push('click')">Also R</button><div id=host></div>
      <input id=fourth accesskey=y><iframe src=/frame></iframe><script>
      const entered = [];
      second.addEventListener('focus', () => entered.push('second'));
      third.addEventListener('focus', () => entered.push('third'));
      const inner = host.attachShadow({ mode: 'closed' }).appendChild(document.createElement('input'));
      inner.accessKey = 'r';
      inner.addEventListener('focus', () => entered.push('closed'));
      fourth.addEventListener('focus', () => entered.push('fourth'));
      addEventListener('message', ({ data }) => entered.push(data));
      setInterval(() => fetch('/seen?' + encodeURIComponent(JSON.stringify(
        { first: first.value, second: second.value + inner.value, focused: document.activeElement.id, entered, width: innerWidth }))), 100);
    </script>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const { x, y } = s.site.view();
  await s.call('browser_navigate', { tabId: s.space.tabId, url: `http://127.0.0.1:${address.port}/` });
  await delay(1_000);
  await s.person.click({ x: x + 800, y: y + 200 });
  await until(async () => seen.width || undefined, 'the page to report', t.signal);
  const width = seen.width;

  const text = 'abcdefghij'.repeat(30);
  let finished = false;
  const typing = s.agent.call('browser_type', { tabId: s.space.tabId, target: '#first', text }).finally(() => { finished = true; });
  await until(async () => seen.first.length > 20 || undefined, 'the Agent to be typing', t.signal);
  await s.person.press(...SIDE_PANEL);
  assert.equal(finished, false, 'the Person pressed the shortcut while the Agent typed');
  await until(async () => seen.width < width || undefined, 'the side panel to open', t.signal);
  // The old keys are no command now, and the Shield keeps them from the page as any other.
  await s.person.press('Alt_L', 'Shift_L', 'r');
  const result = await typing;
  assert.equal(result.isError, false, result.text);
  await delay(1_000);
  assert.deepEqual({ ...seen, width: 0 }, { first: text, second: '', focused: 'first', entered: [], width: 0 });
});
