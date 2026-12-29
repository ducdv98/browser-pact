import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { SpaceSummary } from '../../shared/protocol.ts';
import { within } from '../unit/broker-wire.ts';
import { until } from '../unit/firefox-fixture.ts';
import { firefoxHarness } from './harness.ts';
import { firefoxPerson } from './person.ts';

export const downloadText = 'Receipt of the test shop\n';

/** Page code that tells the server what reached the page. */
const reporter = `
  const frame = new URLSearchParams(location.search).get('frame') ?? 'top';
  const report = (what) => fetch('/log?' + encodeURIComponent(frame + ' ' + what));
`;

const files = `<!doctype html><title>files</title><style>iframe { width: 300px; height: 80px; }</style>
<input id="upload" type="file" multiple aria-label="Upload"><br>
<button id="chooser" onclick="veiled.click()">Choose a file</button> <input id="veiled" type="file" hidden><br>
<button id="detached" onclick="const input = document.createElement('input'); input.type = 'file';
  input.onchange = () => send('detached', input); input.click()">Attach</button>
<button id="asked" onclick="if (confirm('Attach?')) veiled.click()">Ask first</button>
<button id="nothing">No chooser</button> <span id="shell"></span><button id="closed" onclick="sealed.click()">Sealed</button><br>
<a id="download" href="/receipt">Download</a> <a id="popup" href="/popup" target="_blank">Popup</a>
<a id="newtab" href="/receipt" target="_blank">Download in a new tab</a><br>
<iframe id="same" src="/frame?frame=same"></iframe><iframe id="cross" src="CROSS/frame?frame=cross"></iframe>
<script>${reporter}
  async function send(name, input) {
    const read = await Promise.all(Array.from(input.files, async (file) => file.name + '=' + await file.text()));
    report(name + ' ' + read.join(','));
  }
  const sealed = document.createElement('input');
  sealed.type = 'file';
  sealed.onchange = () => send('sealed', sealed);
  shell.attachShadow({ mode: 'closed' }).append(sealed);
  sealed.style.width = '1px';
  for (const input of document.querySelectorAll('input[type=file]')) input.onchange = () => send(input.id, input);
</script>`;

const fileFrame = `<!doctype html><title>frame</title>
<input id="inframe" type="file" aria-label="In FRAME"><script>${reporter}
  inframe.onchange = async () => report('inframe ' + inframe.files[0].name + '=' + await inframe.files[0].text());
</script>`;

const dialogs = `<!doctype html><title>dialogs</title>
<button id="prompt" onclick="done(prompt('Shipment note?', 'none'))">Prompt</button>
<button id="confirm" onclick="done(confirm('Ship today?'))">Confirm</button>
<button id="alert" onclick="alert('Check shipment'); done('alert closed')">Alert</button>
<button id="press" onmousedown="alert('Pressed'); done('press closed')">Press</button>
<input id="keys" aria-label="Keys" onkeydown="if (event.key === 'x') alert('Typed x')">
<select id="select" aria-label="Fruit" onchange="alert('Changed'); done('changed')"><option>Apple</option><option>Banana</option></select>
<button id="later" onclick="setTimeout(() => { alert('Later'); done('later closed') }, 2500)">Later</button>
<button id="plain">Plain</button><br>
<iframe src="/dialog-frame?frame=same"></iframe>
<script>${reporter}
  function done(value) { window.answer = String(value); report('answer ' + value); }
  plain.onclick = () => report('plain clicked');
</script>`;

const dialogFrame = `<!doctype html><title>frame</title>
<button id="framed" onclick="alert('From the frame'); report('framed closed')">Framed</button><script>${reporter}</script>`;

const drag = `<!doctype html><title>drag</title><style>
  body { margin: 0; font: 14px sans-serif; user-select: none; }
  .box { position: absolute; width: 90px; height: 50px; border: 1px solid; box-sizing: border-box; }
  #handle { left: 20px; top: 20px; background: #cfc; } #target { left: 300px; top: 20px; }
  #native { left: 20px; top: 100px; background: #ccf; } #zone { left: 300px; top: 100px; }
  #picture { position: absolute; left: 160px; top: 100px; width: 50px; height: 50px; }
  #area { position: absolute; left: 300px; top: 180px; width: 200px; height: 60px; }
  iframe { position: absolute; top: 270px; width: 300px; height: 90px; border: 0; }
  #same { left: 0; } #cross { left: 320px; }
</style>
<div id="handle" class="box">Handle</div><div id="target" class="box">Target</div>
<div id="native" class="box" draggable="true">Native</div><div id="zone" class="box">Zone</div>
<img id="picture" alt="Picture" src="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='50' height='50'><rect width='50' height='50'/></svg>">
<textarea id="area" aria-label="Area"></textarea>
<div id="snag" class="box" style="left: 20px; top: 180px">Snag</div>
<div id="probe" class="box" style="left: 160px; top: 180px">Probe</div>
<iframe id="same" src="/drag-frame?frame=same"></iframe><iframe id="cross" src="CROSS/drag-frame?frame=cross"></iframe>
<script>${reporter}
  let snagged = false;
  snag.onpointerdown = () => { snagged = true; };
  addEventListener('pointermove', () => { if (snagged) { snagged = false; alert('Mid drag'); } });
  probe.onmousemove = (event) => report('buttons ' + event.buttons);
  let held;
  handle.onpointerdown = () => { held = 0; report('down'); };
  addEventListener('pointermove', () => {
    if (held === undefined) return;
    held += 1;
    // A slow page, so that a drag of the Agent takes a while.
    if (window.slow) for (const end = Date.now() + slow; Date.now() < end;);
  });
  addEventListener('pointerup', (event) => {
    if (held === undefined) return;
    report('up on ' + document.elementFromPoint(event.clientX, event.clientY).id + (held > 3 ? ' after moves' : ''));
    held = undefined;
  });
  for (const type of ['dragstart', 'dragenter', 'dragover', 'drop']) {
    addEventListener(type, (event) => {
      if (type === 'dragover' || type === 'dragenter') event.preventDefault();
      if (type === 'drop') { event.preventDefault(); report('drop ' + event.target.id + ' ' + event.dataTransfer.getData('text/plain')); }
      else if (type === 'dragstart') report('dragstart ' + event.target.id);
    });
  }
  const point = () => report('screen ' + mozInnerScreenX + ' ' + mozInnerScreenY);
  addEventListener('load', point);
</script>`;

const dragFrame = `<!doctype html><title>frame</title><style>
  body { margin: 0; user-select: none; } button { position: absolute; top: 10px; width: 80px; height: 40px; }
</style><button id="from" style="left: 10px">From</button><button id="to" style="left: 180px">To</button><script>${reporter}
  let held = false;
  from.onpointerdown = () => { held = true; };
  addEventListener('pointerup', (event) => {
    if (held) report('dropped on ' + document.elementFromPoint(event.clientX, event.clientY).id);
    held = false;
  });
</script>`;

/** A page of the Person: it reports what their own picker, dialog and leave-page warning do. */
const mine = `<!doctype html><title>mine</title>
<input type="file" style="position: fixed; left: 20px; top: 20px; width: 300px; height: 40px"
  onclick="report('picker asked')" oncancel="report('picker closed')">
<button style="position: fixed; left: 20px; top: 100px; width: 200px; height: 40px"
  onclick="alert('Yours'); report('alert answered')">Alert</button>
<a style="position: fixed; left: 20px; top: 180px" href="/dialogs">Leave</a>
<p id="used" style="position: fixed; left: 20px; top: 240px">Text</p>
<script>${reporter}
  addEventListener('beforeunload', (event) => event.preventDefault());
  addEventListener('load', () => report('screen ' + mozInnerScreenX + ' ' + mozInnerScreenY));
</script>`;

export async function pageSite(t: TestContext) {
  const log: string[] = [];
  let port = 0;
  const server = createServer((request, response) => {
    const url = new URL(request.url!, 'http://site');
    const html = (body: string) => response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      .end(body.replaceAll('CROSS', `http://localhost:${port}`).replaceAll('FRAME', url.searchParams.get('frame') ?? ''));
    if (url.pathname === '/log') log.push(decodeURIComponent(url.search.slice(1)));
    else if (url.pathname === '/receipt') {
      return response.writeHead(200, { 'Content-Disposition': 'attachment; filename="receipt.txt"' }).end(downloadText);
    } else if (url.pathname === '/popup') {
      return html(`<!doctype html><title>Receipt popup</title><a id="download-close" href="/receipt"
        onclick="setTimeout(() => window.close(), 800)">Download and close</a>`);
    } else if (url.pathname === '/files') return html(files);
    else if (url.pathname === '/frame') return html(fileFrame);
    else if (url.pathname === '/mine') return html(mine);
    else if (url.pathname === '/dialogs') return html(dialogs);
    else if (url.pathname === '/dialog-frame') return html(dialogFrame);
    else if (url.pathname === '/drag') return html(drag);
    else if (url.pathname === '/drag-frame') return html(dragFrame);
    response.writeHead(204).end();
  });
  server.listen(0);
  t.after(() => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }));
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address !== 'object') throw new Error('The test site did not start.');
  port = address.port;

  const find = (prefix: string) => until(async () => log.find((entry) => entry.startsWith(prefix)),
    `the page to report "${prefix}": ${log.join('; ')}`, t.signal);
  return { url: (path: string) => `http://127.0.0.1:${port}${path}`, log, saw: find };
}

/** The arguments that these tools require. */
const required: Record<string, object> = {
  browser_click: { button: 'left', clickCount: 1 }, browser_press: { repeat: 1 }, browser_select: { force: false },
};

export type Agent = Awaited<ReturnType<Awaited<ReturnType<typeof firefoxHarness>>['agent']>>;

export function calls(agent: Agent) {
  async function call<T = any>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const reply = await agent.call(name, { ...required[name], ...args });
    assert.equal(reply.isError, false, `${name} ${JSON.stringify(args)}: ${reply.text}`);
    return (/^[{[]/.test(reply.text) ? JSON.parse(reply.text) : reply.text) as T;
  }
  async function refuses(name: string, args: Record<string, unknown>, error: RegExp) {
    const reply = await agent.call(name, { ...required[name], ...args });
    assert.equal(reply.isError, true, `${name}: ${reply.text}`);
    assert.match(reply.text, error);
    return reply.text;
  }
  return { call, refuses };
}

/** An Agent with a Space on one of the pages. */
export async function onPage(t: TestContext, path: string, homepage?: string) {
  const site = await pageSite(t);
  const harness = await firefoxHarness(t, homepage === undefined ? {}
    // The picker as a window of Firefox's own, not one of the desktop's portal, so that a test can see it.
    : { prefs: [`user_pref("browser.startup.homepage", ${JSON.stringify(site.url(homepage))});`,
      'user_pref("widget.use-xdg-desktop-portal.file-picker", 0);'] });
  const agent = await harness.agent('Claude Code');
  const { call, refuses } = calls(agent);
  const space = await call<SpaceSummary & { tabId: number }>('spaces_create', { name: 'Page', url: site.url(path) });
  const { tabId, spaceId } = space;
  await call('browser_navigate', { tabId, url: site.url(path) });
  return { site, harness, agent, call, refuses, space, tabId, spaceId, person: firefoxPerson(t) };
}

/** A program beside the browser that the Person can drag text out of. */
export async function dragSource(t: TestContext, x: number, y: number) {
  const child = spawn('/usr/bin/python3', [fileURLToPath(new URL('x11-drag-source.py', import.meta.url)), String(x), String(y)],
    { stdio: ['ignore', 'pipe', 'inherit'] });
  const closed = once(child, 'close');
  t.after(async () => {
    child.kill('SIGTERM');
    await within(closed, 'the drag source to exit');
  });
  const lines: string[] = [];
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => lines.push(...chunk.split('\n').filter(Boolean)));
  const printed = (prefix: string, count = 1) => until(async () => lines.filter((line) => line.startsWith(prefix))[count - 1],
    `the drag source to print "${prefix}"`, t.signal);
  await printed('ready');
  return { at: { x: x + 60, y: y + 30 }, ended: (count: number) => printed('end ', count) };
}
