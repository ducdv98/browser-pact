import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { SpaceSummary } from '../../shared/protocol.ts';
import { until } from '../unit/firefox-fixture.ts';
import { firefoxHarness } from './harness.ts';
import { firefoxPerson } from './person.ts';

/**
 * Scripts report what they do with an image request (`beat('name')`), which is sent by assigning a property and so
 * depends on no timer, request function or listener.
 */
const page = (port: number, url: URL) => `<!doctype html><title>${url.pathname === '/' ? 'scripts' : 'frame'}</title>
  <main id="greeting">${url.pathname === '/' ? 'Hello there' : `In the ${url.searchParams.get('name')} frame`}</main>
  ${url.pathname === '/' ? `<input id="name" aria-label="Name"><input type="password" aria-label="Secret" value="hunter2">
  <button id="go" onclick="document.getElementById('greeting').textContent = 'Saved ' + document.getElementById('name').value;
    history.pushState(null, '', '/?saved')">Save</button>` : ''}
  <p id="ticks">0</p><p id="secret" hidden>hidden</p>
  ${url.pathname === '/' ? `<iframe id="same" src="/frame?name=same"></iframe>
  <iframe id="cross" src="http://localhost:${port}/frame?name=cross"></iframe>` : ''}
  <script>
    window.appState = { user: 'ann' };
    setInterval(() => { document.getElementById('ticks').textContent = String(Date.now()); }, 40);
    addEventListener('load', () => {
      const report = () => fetch('/view', { method: 'POST',
        body: JSON.stringify({ x: mozInnerScreenX, y: mozInnerScreenY, width: innerWidth, height: innerHeight }) });
      if (top === window) { report(); addEventListener('resize', report); }
    });
  </script>`;

export interface View { x: number; y: number; width: number; height: number }

export async function scriptSite(t: TestContext) {
  const beats = new Map<string, number>();
  const seen: string[] = [];
  let view: View | undefined;
  let port = 0;
  const server = createServer((request, response) => {
    const url = new URL(request.url!, 'http://site');
    if (url.pathname === '/view') {
      let body = '';
      request.on('data', (chunk) => { body += chunk; });
      request.on('end', () => { view = JSON.parse(body); response.writeHead(204).end(); });
      return;
    }
    if (url.pathname === '/beat') {
      beats.set(url.search.slice(1).split('&')[0], (beats.get(url.search.slice(1).split('&')[0]) ?? 0) + 1);
      response.writeHead(204).end();
      return;
    }
    seen.push(url.pathname);
    if (url.pathname === '/events') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      const timer = setInterval(() => response.write('data: tick\n\n'), 50);
      response.on('close', () => clearInterval(timer));
      return;
    }
    // Sends the head of a reply at once, and no end of its body until the request is given up.
    if (url.pathname === '/slow') {
      response.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' });
      response.write('[');
      return;
    }
    if (url.pathname === '/data') return void response.writeHead(200, { 'Content-Type': 'text/plain' }).end('from the server');
    response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' }).end(page(port, url));
  });
  server.listen(0);
  await once(server, 'listening');
  t.after(() => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  port = address.port;
  return {
    url: `http://127.0.0.1:${port}/`,
    seen,
    beats,
    view() {
      assert.ok(view, 'the page has not reported its place');
      return view;
    },
  };
}

/** Page code that sends `name` to the server, as `beat('name')` in the Agent's scripts. */
export const BEAT = 'const beat = (name) => { new Image().src = "/beat?" + name + "&" + Math.random(); };';

export async function setup(t: TestContext) {
  const site = await scriptSite(t);
  const harness = await firefoxHarness(t);
  const agent = await harness.agent('Scripts');
  async function call<T = any>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const reply = await agent.call(name, args);
    assert.equal(reply.isError, false, `${name} ${JSON.stringify(args)}: ${reply.text}`);
    return (/^[[{"0-9-]|^(true|false|null)$/.test(reply.text) ? JSON.parse(reply.text) : reply.text) as T;
  }
  async function refuses(name: string, args: Record<string, unknown>, error: RegExp, by = agent) {
    const reply = await by.call(name, args);
    assert.equal(reply.isError, true, `${name}: ${reply.text}`);
    assert.match(reply.text, error);
    return reply.text;
  }
  const space = await call<SpaceSummary & { tabId: number }>('spaces_create', { name: 'Scripts', url: site.url });
  const { tabId, spaceId } = space;
  await until(async () => { try { return site.view(); } catch { return undefined; } }, 'the page to load', t.signal);
  const evaluate = <T = unknown>(expression: string, args: object = {}) => call<T>('browser_evaluate', { tabId, expression, ...args });
  const control = async (expected: SpaceSummary['control']) => {
    await until(async () => (await call<{ spaces: SpaceSummary[] }>('spaces_list')).spaces[0].control === expected || undefined,
      `the Space to be ${expected}`, t.signal);
  };
  const person = firefoxPerson(t);
  const takeOverShortcut = () => person.press('Alt_L', 'Shift_L', 'k');
  /** Until each of the names has been heard of. */
  const beating = (...names: string[]) => until(async () => names.every((name) => (site.beats.get(name) ?? 0) > 1) || undefined,
    `the scripts to run; heard ${JSON.stringify([...site.beats])}`, t.signal);
  /** What was heard of in a second, after what was under way has arrived. */
  async function heard() {
    await delay(700);
    const before = new Map(site.beats);
    await delay(1_200);
    return [...site.beats].filter(([name, count]) => count !== before.get(name)).map(([name]) => name);
  }
  return {
    site, harness, agent, call, refuses, space, tabId, spaceId, evaluate, control, person, takeOverShortcut, beating, heard,
    async takeOver() {
      await takeOverShortcut();
      await control('USER_CONTROL');
    },
    async giveBack() {
      await takeOverShortcut();
      await control('AGENT_CONTROL');
    },
    /** The Dock's last button, in the corner. */
    async stop() {
      const { x, y, width, height } = site.view();
      await person.click({ x: x + width - 45, y: y + height - 30 });
      await control('STOPPED');
    },
    /** A click of the Person on an empty spot of the page. */
    async personClicks() {
      const { x, y, width } = site.view();
      await person.click({ x: x + width - 100, y: y + 40 });
    },
  };
}

export type Setup = Awaited<ReturnType<typeof setup>>;
