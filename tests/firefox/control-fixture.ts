import { once } from 'node:events';
import { createServer } from 'node:http';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { until } from '../unit/firefox-fixture.ts';
import type { Point } from './person.ts';

/** Page code that tells the server what the Person's input did to the page. */
const reporter = `
  const frame = new URLSearchParams(location.search).get('frame') ?? 'top';
  const report = (what) => fetch('/log?' + encodeURIComponent(frame + ' ' + what));
  for (const type of ['mousedown', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu', 'keydown', 'keyup', 'input', 'wheel',
      'dragstart', 'drop', 'paste']) {
    addEventListener(type, () => report(type), { capture: true });
  }
  addEventListener('mouseover', (event) => { if (event.target.id === 'hover') report('hover'); }, { capture: true });
  addEventListener('scroll', () => report('scroll'), { capture: true });
  addEventListener('compositionstart', () => report('compositionstart'), { capture: true });
  addEventListener('pageshow', () => report('pageshow' + location.search));
  document.addEventListener('selectionchange', () => { if (String(getSelection())) report('selection'); });
  const layout = () => {
    const places = {};
    for (const element of document.querySelectorAll('[id]')) {
      const { x, y, width, height } = element.getBoundingClientRect();
      places[element.id] = { x, y, width, height };
    }
    const view = { x: mozInnerScreenX, y: mozInnerScreenY, width: innerWidth, height: innerHeight };
    fetch('/layout?frame=' + frame, { method: 'POST', body: JSON.stringify({ places, view }) });
  };
  addEventListener('load', () => setTimeout(layout, 100));
`;

const controls = `
  <style>
    body { margin: 0; font: 16px sans-serif; }
    #button, #field, #check, #range, #text, #hover { position: absolute; left: 10px; }
    #button { top: 10px; width: 120px; height: 30px; }
    #field { top: 50px; width: 200px; height: 24px; }
    #check { top: 90px; width: 20px; height: 20px; }
    #range { top: 120px; width: 200px; }
    #text { top: 150px; margin: 0; width: 300px; }
    #hover { top: 180px; width: 100px; height: 30px; background: #ccc; }
  </style>
  <button id="button" accesskey="b">Button</button>
  <input id="field" autofocus>
  <input id="check" type="checkbox" accesskey="k">
  <input id="range" type="range" min="0" max="100" value="0">
  <p id="text">Some text to select here</p>
  <div id="hover">Hover</div>`;

export interface Place { x: number; y: number; width: number; height: number }
interface Layout { places: Record<string, Place>; view: Place }

export const centre = ({ x, y, width, height }: Place): Point => ({ x: x + width / 2, y: y + height / 2 });

/** A page with things to click, type in, scroll and drag, and three frames: of its origin, of another, and inline. */
export async function controlSite(t: TestContext) {
  const log: string[] = [];
  const layouts = new Map<string, Layout>();
  let shield = 'down';
  let busy = 0;
  let port = 0;
  const server = createServer((request, response) => {
    const url = new URL(request.url!, 'http://site');
    if (url.pathname === '/log') log.push(url.search.slice(1) && decodeURIComponent(url.search.slice(1)));
    else if (url.pathname === '/shield') shield = url.search.slice(1);
    else if (url.pathname === '/busy') {
      response.writeHead(200).end(String(busy));
      busy = 0;
      return;
    }
    else if (url.pathname === '/layout') {
      let body = '';
      request.on('data', (chunk) => { body += chunk; });
      request.on('end', () => layouts.set(url.searchParams.get('frame')!, JSON.parse(body)));
    } else if (url.pathname === '/frame') {
      response.writeHead(200, { 'Content-Type': 'text/html' })
        .end(`<title>frame</title>${controls}<script>${reporter}</script>`);
      return;
    } else {
      const inline = `<style>body{margin:0}button{width:120px;height:30px}</style><button id=inline>Inline</button><script>
        inline.onclick = () => parent.report('inline click'); inline.onmousedown = () => parent.report('inline mousedown');</script>`;
      response.writeHead(200, { 'Content-Type': 'text/html' }).end(`<title>controls</title>${controls}
        <style>
          #drag { position: absolute; left: 10px; top: 220px; width: 60px; height: 30px; background: #fa0; }
          #drop { position: absolute; left: 120px; top: 220px; width: 100px; height: 30px; background: #0af; }
          #scroller { position: absolute; left: 10px; top: 260px; width: 200px; height: 60px; overflow: scroll; }
          iframe { position: absolute; left: 340px; width: 340px; height: 215px; border: 0; }
          #same { top: 0; } #cross { top: 220px; } #srcdoc { left: 10px; top: 330px; width: 200px; height: 40px; }
          #tall { height: 4000px; }
        </style>
        <div id="drag" draggable="true">Drag</div><div id="drop">Drop</div>
        <div id="scroller"><div style="height: 600px">Scroll me</div></div>
        <iframe id="same" src="/frame?frame=same"></iframe>
        <iframe id="cross" src="http://localhost:${port}/frame?frame=cross"></iframe>
        <iframe id="srcdoc" srcdoc="${inline.replaceAll('"', '&quot;')}"></iframe>
        <div id="tall"></div>
        <script>
          ${reporter}
          window.report = report;
          drop.ondragover = (event) => event.preventDefault();
          setInterval(async () => {
            const busy = Number(await (await fetch('/busy')).text());
            if (!busy) return;
            report('busy');
            // The report must be on its way before the page stops doing anything else.
            setTimeout(() => {
              for (const end = Date.now() + busy; Date.now() < end;);
              report('idle');
            }, 200);
          }, 100);
          let last;
          setInterval(() => {
            // Only the Shield's blocker, or nothing of browser-pact, is at this spot, left of where a scrollbar can show.
            const up = document.elementFromPoint(innerWidth - 40, 4)?.localName === 'browser-pact-overlay' ? 'up' : 'down';
            // With the Shield down, the overlay is at a spot only where the Dock is.
            let dockLeft = 0;
            if (up === 'down') {
              for (let x = innerWidth - 4; x > 0; x -= 4) {
                if (document.elementFromPoint(x, innerHeight - 31)?.localName === 'browser-pact-overlay') dockLeft = x;
              }
            }
            const state = up + '&' + innerWidth + '&' + scrollY + '&' + scroller.scrollTop + '&' + range.value + '&' + check.checked + '&' + field.value + '&' + dockLeft;
            if (state !== last) fetch('/shield?' + (last = state));
          }, 50);
        </script>`);
      return;
    }
    response.writeHead(204).end();
  });
  server.listen(0);
  t.after(() => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }));
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address !== 'object') throw new Error('The test site did not start.');
  port = address.port;

  const state = () => {
    const [up, width, scrollY, scrollerTop, range, checked, value, dockLeft] = shield.split('&');
    return { shield: up, width: Number(width), scrollY: Number(scrollY), scrollerTop: Number(scrollerTop), range, checked, value, dockLeft: Number(dockLeft) };
  };
  return {
    url: `http://127.0.0.1:${port}/`,
    log,
    state,
    async loaded() {
      return until(async () => ['top', 'same', 'cross'].every((frame) => layouts.has(frame)) || undefined,
        'the page and its frames to report their places', t.signal);
    },
    forget() { layouts.clear(); log.length = 0; shield = 'down'; },
    /** Where an element is on the screen. A frame of another origin cannot tell, so its iframe's place counts. */
    place(id: string, frame = 'top'): Place {
      const view = layouts.get('top')!.view;
      const iframe = frame === 'top' ? { x: 0, y: 0 } : layouts.get('top')!.places[frame];
      const { x, y, width, height } = layouts.get(frame)!.places[id];
      return { x: view.x + iframe.x + x, y: view.y + iframe.y + y, width, height };
    },
    /** The view's width in page pixels, which a zoom changes. */
    async width() {
      await delay(300);
      return state().width;
    },
    view() { return layouts.get('top')!.view; },
    /** The left edge of the Dock in the view, once it shows and the Shield is down. */
    dockLeft() {
      return until(async () => state().dockLeft || undefined, 'the Dock to show on the free page', t.signal);
    },
    shield(up: 'up' | 'down') {
      return until(async () => state().shield === up || undefined, `the Shield to be ${up}`, t.signal);
    },
    /** Keeps the page's own thread busy, and waits until it starts. */
    async busy(milliseconds: number) {
      busy = milliseconds;
      await until(async () => log.includes('top busy') || undefined, 'the page to be busy', t.signal);
      await delay(300);
    },
    /** Waits for reports that are under way. */
    async settled() {
      await delay(300);
      return { log: [...log], ...state() };
    },
  };
}
