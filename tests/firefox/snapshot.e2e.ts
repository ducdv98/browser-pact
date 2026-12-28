import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { firefoxHarness } from './harness.ts';

const HARD = `<!doctype html><meta charset=utf-8><title>Hard cases</title>
<style>.req::after{content:" *"} .hid{visibility:hidden} .off{display:none} #star::before{content:"\\2605"}</style>
<main><h1>Hard cases</h1>
<span id="l1">Labelled</span> <span id="l2">twice</span><input aria-labelledby="l1 l2">
<label>Wrapped <input type="checkbox" checked></label>
<label for="pw">Secret</label><input id="pw" type="password" value="hunter2">
<label class="req" for="rq">Needed</label><input id="rq" value="typed">
<input placeholder="Only a placeholder">
<button><svg width="16" height="16"><title>Delete row</title><circle cx="8" cy="8" r="6"/></svg></button>
<button aria-label="Close dialog">x</button>
<button id="star"></button>
<button><img src="data:," alt="Save"></button>
<div role="button" tabindex="0">Div button</div>
<div aria-hidden="true"><button>Hidden from readers</button></div>
<button class="hid">Invisible</button><button class="off">Not shown</button>
<details><summary>More options</summary><button>Inside details</button></details>
<select aria-label="Colour"><option>Red</option><option selected>Green</option></select>
<div contenteditable="true" aria-label="Editor">Some <b>bold</b> text</div>
<input type="date" aria-label="Due">
<fieldset><legend>Delivery</legend><label><input type="radio" name="d" checked>Post</label><label><input type="radio" name="d">Courier</label></fieldset>
<div id="open"></div><div id="closed"></div><div id="slotted"><span>Slotted text</span></div>
<ul role="tablist"><li role="tab" aria-selected="true">One</li><li role="tab">Two</li></ul>
</main>
<script>
document.querySelector('#open').attachShadow({mode:'open'}).innerHTML = '<button>Open shadow button</button>';
document.querySelector('#closed').attachShadow({mode:'closed'}).innerHTML = '<button>Closed shadow button</button>';
document.querySelector('#slotted').attachShadow({mode:'open'}).innerHTML = '<a href="/x">Shadow link <slot></slot></a>';
</script>`;

/** Page code that would falsify a Snapshot read with the page's own globals, or by named form controls. */
const HOSTILE = `<form id="f"><input name="getAttribute"><input name="tagName"><input name="childNodes"><input name="shadowRoot"><input name="localName"></form>
<img name="activeElement" alt=""><img name="body" alt="">
<script>
const lie = () => 'Forged';
for (const [proto, name] of [[Element.prototype, 'getAttribute'], [Element.prototype, 'getBoundingClientRect'],
  [Element.prototype, 'getClientRects'], [Element.prototype, 'querySelectorAll'], [Element.prototype, 'matches'],
  [Document.prototype, 'querySelectorAll'], [Array, 'from'], [Array.prototype, 'map'], [Array.prototype, 'filter'],
  [JSON, 'stringify'], [String.prototype, 'replace'], [window, 'getComputedStyle'], [crypto.__proto__, 'randomUUID'],
  [WeakMap.prototype, 'get'], [Map.prototype, 'get']]) proto[name] = lie;
for (const [proto, name] of [[Node.prototype, 'childNodes'], [Node.prototype, 'textContent'], [Element.prototype, 'localName'],
  [CharacterData.prototype, 'data'], [HTMLInputElement.prototype, 'value'], [HTMLInputElement.prototype, 'type'],
  [HTMLElement.prototype, 'title']]) Object.defineProperty(proto, name, { get: lie, configurable: true });
globalThis.browserPact = { token: 'forged', next: 1, ids: new WeakMap(), chunks: [] };
document.title = 'Real title';
</script>`;

async function serve(t: TestContext, pages: (path: string) => string) {
  const server = createServer((request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(pages(request.url!));
  });
  server.listen(0, '127.0.0.1');
  t.after(() => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }));
  await once(server, 'listening');
  const { port } = server.address() as { port: number };
  return (path: string, host = '127.0.0.1') => `http://${host}:${port}${path}`;
}

async function open(t: TestContext, pages: (path: string, url: (path: string, host?: string) => string) => string) {
  const harness = await firefoxHarness(t);
  const url = await serve(t, (path) => pages(path, url));
  const agent = await harness.agent('Snapshot');
  const reply = async (name: string, args: Record<string, unknown>) => agent.call(name, args);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await agent.call(name, args);
    assert.equal(result.isError, false, result.text);
    return result.text;
  };
  const { tabId } = JSON.parse(await call('spaces_create', { name: 'Snapshot' }));
  return {
    url, tabId, reply, call,
    go: (path: string) => call('browser_navigate', { tabId, url: url(path) }),
    snapshot: (options: Record<string, unknown> = {}) => call('browser_snapshot', { tabId, scope: 'full_page', ...options }),
  };
}

/** Each line that carries a ref, as `role "name"`. */
const actionable = (snapshot: string) => snapshot.split('\n').flatMap((line) => {
  const match = /^\s*- (\S+)( "(?:[^"\\]|\\.)*")? @\d+/.exec(line);
  return match ? [match[1] + (match[2] ?? '')] : [];
});
const refOf = (snapshot: string, what: string) => {
  const line = snapshot.split('\n').find((item) => item.trim().startsWith(`- ${what} @`));
  assert.ok(line, `${what} in\n${snapshot}`);
  return / (@\d+)/.exec(line)![1];
};

test('the Snapshot reports what can be acted on, and page code cannot change it', { timeout: 60_000 }, async (t) => {
  const page = await open(t, (path) => path === '/hostile' ? HARD + HOSTILE : HARD.replace('Hard cases</title>', 'Real title</title>'));
  await page.go('/plain');
  const plain = await page.snapshot();
  assert.deepEqual(actionable(plain), [
    'heading "Hard cases"', 'textbox "Labelled twice"', 'checkbox "Wrapped"', 'textbox "Secret"', 'textbox "Needed *"',
    'textbox "Only a placeholder"', 'button "Delete row"', 'image "Delete row"', 'button "Close dialog"', 'button "★"',
    'button "Save"', 'image "Save"', 'button "Div button"', 'DisclosureTriangle "More options"', 'combobox "Colour"',
    'option "Red"', 'option "Green"', 'textbox "Editor"', 'textbox "Due"', 'radio "Post"', 'radio "Courier"',
    'button "Open shadow button"', 'link "Shadow link Slotted text"', 'tab "One"', 'tab "Two"',
  ]);
  assert.match(plain, /^url: .*\/plain\ntitle: Real title\n/);
  assert.match(plain, /checkbox "Wrapped" @\d+ \[checked\]/);
  assert.match(plain, /textbox "Needed \*" @\d+ value="typed"/);
  assert.match(plain, /combobox "Colour" @\d+ value="Green"/);
  assert.match(plain, /tab "One" @\d+ \[selected\]/);
  assert.doesNotMatch(plain, /hunter2|Invisible|Not shown|Inside details|Hidden from readers|Closed shadow/);

  await page.go('/hostile');
  const hostile = await page.snapshot();
  assert.match(hostile, /title: Real title\n/);
  assert.doesNotMatch(hostile, /Forged|forged/);
  for (const line of actionable(plain)) assert.ok(actionable(hostile).includes(line), line);
});

test('text that only names an inner element is kept, and rows are not named by their cells', { timeout: 60_000 }, async (t) => {
  const page = await open(t, () => `<!doctype html><meta charset=utf-8><title>Table</title>
<style>.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}</style>
<table><thead><tr><th>Browser</th><th>Since</th></tr></thead>
<tbody><tr><th scope="row">map</th><td><button type="button"><div><span class="sr">Edge – </span>
<abbr title="Full support"><span aria-hidden="false">Full support</span></abbr></div><span>12</span></button></td></tr></tbody></table>
<div><abbr title="Full support"><span>Yes</span></abbr> <span role="img" aria-label="Partial support"></span></div>
<table><tr><td>Left</td><td>Right</td></tr></table>`);
  await page.go('/table');
  const snapshot = await page.snapshot();
  assert.match(snapshot, /button "Edge – Full support 12" @\d+/);
  assert.match(snapshot, /- row @\d+\n/);
  assert.doesNotMatch(snapshot, /- row "/);
  assert.match(snapshot, /rowheader "map"/);
  assert.match(snapshot, /image "Partial support"/);
  assert.match(snapshot, /- LayoutTable\b|text "Left"/);
  assert.doesNotMatch(snapshot, /cell(?: "Left")? @\d+\n\s*- text "Left"/);
});

test('refs stay until the page navigates, and root, scope and maxLines select what is printed', { timeout: 60_000 }, async (t) => {
  const page = await open(t, (path) => `<!doctype html><title>${path.slice(1)}</title>
<nav><a href="#a">Menu</a></nav><main><button>One</button><button>Two</button></main>
<section id="far" style="margin-top:3000px"><button>Below</button></section>
${'<p>Line</p>'.repeat(60)}
<script>setTimeout(() => { const b = document.createElement('button'); b.textContent = 'Added';
  if (location.pathname === '/first') document.querySelector('nav').prepend(b); document.title = 'ready'; }, 1500)</script>`);
  await page.go('/first');
  const first = await page.snapshot();
  const one = refOf(first, 'button "One"');
  await page.call('browser_navigate', { tabId: page.tabId, url: page.url('/first#a') });
  await new Promise((resolve) => setTimeout(resolve, 1700));
  const second = await page.snapshot();
  assert.equal(refOf(second, 'button "One"'), one);
  assert.equal(refOf(second, 'link "Menu"'), refOf(first, 'link "Menu"'));
  assert.ok(Number(refOf(second, 'button "Added"').slice(1)) > Number(refOf(first, 'button "Below"').slice(1)));

  const viewport = await page.snapshot({ scope: 'viewport' });
  assert.equal(refOf(viewport, 'button "One"'), one);
  assert.doesNotMatch(viewport, /Below/);
  assert.match(viewport, /content below the viewport or outside it was omitted/);

  const main = refOf(await page.snapshot({ root: 'main' }), 'button "One"');
  assert.equal(main, one);
  for (const root of ['main', '#far', 'css=#far', 'text=Below', 'xpath=//section']) {
    const rooted = await page.snapshot({ root });
    assert.deepEqual(actionable(rooted), root === 'main' ? ['button "One"', 'button "Two"'] : ['button "Below"'], root);
  }
  assert.deepEqual(actionable(await page.snapshot({ root: one })), ['button "One"']);
  const missing = await page.reply('browser_snapshot', { tabId: page.tabId, root: '#none' });
  assert.match(missing.text, /^ELEMENT_NOT_FOUND: No element matched #none/);
  const several = await page.reply('browser_snapshot', { tabId: page.tabId, root: 'button' });
  assert.match(several.text, /button matched 4 elements/);
  const invalid = await page.reply('browser_snapshot', { tabId: page.tabId, root: '[[' });
  assert.match(invalid.text, /^BAD_REQUEST:/);

  const short = await page.snapshot({ maxLines: 50 });
  assert.equal(short.split('\n').length, 53);
  assert.match(short, /\(output truncated at 50 lines; pass a root or a larger maxLines\)/);

  await page.go('/second');
  const after = await page.snapshot();
  assert.equal(refOf(after, 'link "Menu"'), '@1');
  assert.deepEqual(actionable(await page.snapshot({ root: '@99' })), []);
});

test('iframes are read in place, also from another origin, and browser_frames lists them', { timeout: 60_000 }, async (t) => {
  const page = await open(t, (path, url) => {
    if (path === '/inner') return '<!doctype html><button>Cross origin</button><p>Far text</p>';
    if (path === '/middle') return `<!doctype html><button>Same origin</button><iframe name="far" src="${url('/inner', 'localhost')}"></iframe>`;
    return `<!doctype html><title>Frames</title><h1>Frames</h1><iframe id="near" src="/middle"></iframe>
<div id="host"></div><script>document.querySelector('#host').attachShadow({mode:'open'}).innerHTML =
  '<iframe name="shadowed" srcdoc="<button>In shadow frame</button>"></iframe>'</script>`;
  });
  await page.go('/frames');
  const snapshot = await page.snapshot();
  assert.deepEqual(actionable(snapshot).filter((line) => !line.startsWith('heading')), [
    'iframe', 'button "Same origin"', 'iframe', 'button "Cross origin"', 'iframe', 'button "In shadow frame"',
  ]);
  assert.match(snapshot, /\n {2}- button "Same origin"/);
  assert.match(snapshot, /\n {4}- button "Cross origin"/);
  const { frames } = JSON.parse(await page.call('browser_frames', { tabId: page.tabId }));
  assert.equal(frames.length, 4);
  const [top, ...inner] = frames;
  assert.equal(top.url, page.url('/frames'));
  const near = inner.find((frame: { ownerElement: string }) => frame.ownerElement === 'iframe#near');
  const far = inner.find((frame: { name: string }) => frame.name === 'far');
  assert.equal(near.parentFrameId, top.frameId);
  assert.equal(near.owner, /- iframe (@\d+)/.exec(snapshot)![1]);
  assert.equal(far.parentFrameId, near.frameId);
  assert.equal(far.url, page.url('/inner', 'localhost'));
  const again = await page.snapshot();
  assert.equal(again, snapshot);
  assert.deepEqual(actionable(await page.snapshot({ root: near.owner })).slice(1, 2), ['button "Same origin"']);
  assert.deepEqual(actionable(await page.snapshot({ root: 'text=Cross origin' })), ['button "Cross origin"']);
});

test('names keep words apart and take what an image, a drawing or a file field says', { timeout: 60_000 }, async (t) => {
  const page = await open(t, () => `<!doctype html><meta charset=utf-8><title>Names</title>
<style>.note::after{content:"#"}</style>
<h2>November<span>&nbsp;</span>9</h2>
<h3>private<picture style="display:contents"><img src="data:," alt=""></picture>and free</h3>
<a href="/one"><svg role="img" aria-labelledby="logo"><title id="logo">Home page</title></svg></a>
<a href="/two"><img src="data:," alt="Review"><blockquote>A long quotation</blockquote>Author</a>
<div draggable="true" style="height:20px">Card</div>
<label>Receipt <input type="file"></label>`);
  await page.go('/names');
  const snapshot = await page.snapshot();
  assert.match(snapshot, /heading "November 9"/);
  assert.match(snapshot, /heading "private and free"/);
  assert.match(snapshot, /link "Home page" @\d+/);
  assert.match(snapshot, /link "Review Author" @\d+/);
  assert.match(snapshot, /group @\d+ \[draggable\]/);
  assert.match(snapshot, /button "Receipt" @\d+ value="No file chosen"/);
});

test('a large page, a tab opened at a page and a blank tab are read', { timeout: 90_000 }, async (t) => {
  const page = await open(t, () => `<!doctype html><title>Large</title>
${Array.from({ length: 20_000 }, (_, at) => `<button id="b${at}">Button number ${at}</button>`).join('')}`);
  const blank = await page.snapshot();
  assert.equal(blank, 'url: about:blank\ntitle: ');
  assert.deepEqual(JSON.parse(await page.call('browser_frames', { tabId: page.tabId })), { frames: [] });

  const { tabId } = JSON.parse(await page.call('spaces_create', { name: 'Opened', url: page.url('/large') }));
  const last = await page.call('browser_snapshot', { tabId, scope: 'full_page', root: '#b19999' });
  assert.match(last, /title: Large\n- button "Button number 19999" @\d+$/);
});

test('elements placed directly under the root element are reported', { timeout: 60_000 }, async (t) => {
  const page = await open(t, () => `<!doctype html><title>Outside</title><body><button>Inside</button></body>
<script>const b = document.createElement('button'); b.textContent = 'Outside body'; document.documentElement.append(b);</script>`);
  await page.go('/outside');
  assert.deepEqual(actionable(await page.snapshot()), ['button "Inside"', 'button "Outside body"']);
});

test('masked text is in no value, name or text line', { timeout: 60_000 }, async (t) => {
  const page = await open(t, () => `<!doctype html><meta charset=utf-8><title>Masked</title>
<style>.m{-webkit-text-security:disc}</style>
<div class="m" contenteditable="true" aria-label="Code">secret-editor</div>
<div contenteditable="true" aria-label="Mixed">open <span class="m">secret-span</span></div>
<p class="m">secret-text</p>
<a href="/x">Send <input class="m" value="secret-value"></a>
<label><input type="checkbox">Use <input class="m" value="secret-field"></label>
<button class="m">secret-button</button>`);
  await page.go('/masked');
  const snapshot = await page.snapshot();
  assert.match(snapshot, /textbox "Code" @\d+/);
  assert.match(snapshot, /textbox "Mixed" @\d+ value="open"/);
  assert.match(snapshot, /link "Send"/);
  assert.doesNotMatch(snapshot, /secret/);
});

test('names and IDs in the page cannot collide with what the walker keeps or uses', { timeout: 60_000 }, async (t) => {
  const names = ['browserPact', 'document', 'crypto', 'location', 'getComputedStyle', 'innerWidth', 'Node', 'Text', 'Element',
    'ShadowRoot', 'HTMLInputElement', 'JSON', 'Map', 'createRange', 'querySelectorAll', 'getElementById', 'activeElement',
    'documentElement', 'body', 'title', 'evaluate'];
  const page = await open(t, () => `<!doctype html><title>Collide</title>
<iframe name="browserPact" srcdoc="<p>framed</p>"></iframe>
<form name="browserPact" id="browserPact"></form>
${names.map((name) => `<img name="${name}" alt=""><div id="${name}"></div><form name="${name}"></form>`).join('')}
<main><button>First</button></main>`);
  await page.go('/collide');
  const first = await page.snapshot();
  assert.match(first, /title: Collide\n/);
  const button = refOf(first, 'button "First"');
  assert.equal(refOf(await page.snapshot(), 'button "First"'), button);
  assert.equal(refOf(await page.snapshot({ root: 'main' }), 'button "First"'), button);
  assert.equal(JSON.parse(await page.call('browser_frames', { tabId: page.tabId })).frames.length, 2);
});
