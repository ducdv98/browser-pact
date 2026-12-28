import { once } from 'node:events';
import { createServer } from 'node:http';
import type { TestContext } from 'node:test';
import { until } from '../unit/firefox-fixture.ts';

/** Page code that tells the server what reached the page, and whether the browser says it is real input. */
const reporter = `
  const frame = new URLSearchParams(location.search).get('frame') ?? 'top';
  const report = (what) => fetch('/log?' + encodeURIComponent(frame + ' ' + what));
  addEventListener('wheel', (event) => report('wheel ' + event.clientX + ',' + event.clientY + ' ' + event.deltaY + ' ' + (event.target.className || of(event.target.parentElement))), { capture: true });
  addEventListener('scroll', () => report('scroll'), { capture: true });
  const of = (target) => target.id || target.localName;
  for (const type of ['mousedown', 'click', 'dblclick', 'contextmenu', 'keydown', 'mouseover', 'input', 'change', 'submit']) {
    addEventListener(type, (event) => {
      if (type === 'mouseover' && !['hover', 'over'].includes(event.target.id)) return;
      const key = event.key === undefined ? '' : ' ' + [event.ctrlKey && 'Control', event.altKey && 'Alt', event.shiftKey && 'Shift', event.key].filter(Boolean).join('+');
      report(type + ' ' + of(event.target) + key + (event.isTrusted ? '' : ' untrusted'));
      if (type === 'submit') event.preventDefault();
    }, { capture: true });
  }
`;

const page = `<!doctype html><title>input</title><style>
  body { margin: 0; font: 16px sans-serif; }
  #tall { height: 3000px; }
  #scroller { width: 200px; height: 60px; overflow: scroll; }
  #hover { width: 100px; height: 30px; background: #ccc; }
  iframe { width: 300px; height: 130px; border: 3px solid; padding: 4px; }
</style>
<button id="button">Button</button>
<input id="check" type="checkbox" aria-label="Check">
<a id="link" href="/next">Next page</a>
<button id="later" onclick="setTimeout(() => this.after('Done later'), 500)">Later</button>
<button id="ask" onclick="alert('Sure?'); this.textContent = 'Answered'">Ask</button>
<a id="popup" href="/popup" target="_blank">Popup</a>
<button id="once" onclick="this.disabled = true">Once</button>
<button id="vanish" onmousedown="this.disabled = true">Gives way</button>
<button id="disabled" disabled>Disabled</button>
<form id="form"><input id="field" aria-label="Field"><input id="secret" type="password" aria-label="Secret"><button type="submit">Send</button></form>
<textarea id="area" aria-label="Area"></textarea>
<div id="rich" contenteditable aria-label="Rich"></div>
<select id="select" aria-label="Fruit"><option value="a">Apple</option><option value="b">Banana</option></select>
<div id="hover">Hover me</div>
<div id="scroller"><div style="height: 600px">Scroll me</div></div>
<iframe id="same" src="/frame?frame=same"></iframe>
<iframe id="cross" src="CROSS/frame?frame=cross"></iframe>
<iframe id="inline" srcdoc="<button id='written'>Written button</button><script>addEventListener('click', (event) => parent.postMessage(event.isTrusted, '*'))</script>"></iframe>
<div id="tall"></div>
<script>${reporter}
  addEventListener('message', (event) => { if (typeof event.data === 'boolean') report('written click ' + event.data); });</script>`;

const framed = `<!doctype html><title>frame</title><style>body { margin: 0; }</style>
<button id="inner">Inner button</button> <input id="within" aria-label="Within">
<select id="pick" aria-label="Pick"><option value="a">Apple</option><option value="b">Banana</option></select>
<div id="over" class="over-FRAME" style="height: 20px">Over</div>
<div class="list-FRAME" style="height: 30px; overflow: scroll"><div style="height: 200px">List</div></div>
<script>${reporter}</script>`;

/** A page with a target for each input tool, and a frame of its own origin and one of another. */
export async function inputSite(t: TestContext) {
  const log: string[] = [];
  let port = 0;
  let busy = 0;
  const server = createServer((request, response) => {
    const url = new URL(request.url!, 'http://site');
    const html = (body: string) => response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(body);
    if (url.pathname === '/log') log.push(decodeURIComponent(url.search.slice(1)));
    else if (url.pathname === '/frame') return html(framed.replaceAll('FRAME', url.searchParams.get('frame')!));
    else if (url.pathname === '/next') return html('<title>next</title><main>Next</main>');
    else if (url.pathname === '/popup') return html('<title>popup</title><main>Popup</main>');
    else if (url.pathname === '/busy') {
      response.writeHead(200).end(String(busy));
      busy = 0;
      return;
    } else if (url.pathname === '/busy-page') {
      return html(`<!doctype html><title>busy</title><button id="button">Button</button> <input id="field"><script>${reporter}
        setInterval(async () => {
          const time = Number(await (await fetch('/busy')).text());
          if (!time) return;
          report('busy');
          setTimeout(() => { for (const end = Date.now() + time; Date.now() < end;); report('idle'); }, 200);
        }, 100);</script>`);
    } else return html(page.replaceAll('CROSS', `http://localhost:${port}`));
    response.writeHead(204).end();
  });
  server.listen(0);
  t.after(() => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }));
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address !== 'object') throw new Error('The test site did not start.');
  port = address.port;

  return {
    url: `http://127.0.0.1:${port}/`,
    log,
    async saw(entry: string) {
      return until(async () => log.includes(entry) || undefined, `the page to report "${entry}": ${log.join('; ')}`, t.signal);
    },
    async busy(milliseconds: number) {
      busy = milliseconds;
      await until(async () => log.includes('top busy') || undefined, 'the page to be busy', t.signal);
      await new Promise((resolve) => setTimeout(resolve, 300));
    },
  };
}
