import { once } from 'node:events';
import { createServer } from 'node:http';
import type { TestContext } from 'node:test';
import { until } from '../unit/firefox-fixture.ts';

/** Page code: what each button does, and a report of what the page sees of its view and browser. */
const script = `
  const out = (text) => { const line = document.createElement('p'); line.textContent = text; document.body.append(line); };
  const read = async (name, url, options) => {
    try {
      const reply = await fetch(url, { cache: 'no-store', ...options });
      out(name + ' ' + reply.status + ' ' + await reply.text());
    } catch { out(name + ' failed'); }
  };
  const actions = {
    api: () => read('api', '/api?api_key=KEY12345&q=shoes', { method: 'POST',
      headers: { authorization: 'Bearer abc123token', 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'hunter2', user: 'ann' }) }),
    data: () => read('data', '/data'),
    moved: () => read('moved', '/moved'),
    broken: () => read('broken', '/drop'),
    // Not document.write, which gives the new window this page's URL.
    written: () => window.open('').document.body.append('written by the page'),
    log: () => {
      console.log('hello', 42);
      console.warn('careful');
      console.error('broke');
      console.log(JSON.stringify({ password: 'hunter2', user: 'ann' }));
      setTimeout(() => { throw new Error('thrown here'); });
      fetch('/logged');
    },
    // Says in the title what is at two spots: only the Shield is at the first, and then the Dock alone at the second.
    watch: () => setInterval(() => {
      const ours = (x, y) => document.elementFromPoint(x, y)?.localName === 'browser-pact-overlay';
      document.title = 'shield=' + (ours(innerWidth - 40, 4) ? 'up' : 'down')
        + ' dock=' + (ours(innerWidth / 2, innerHeight - 31) ? 'shown' : 'none') + ' width=' + innerWidth;
    }, 100),
  };
  for (const button of document.querySelectorAll('button')) button.onclick = () => actions[button.id.replace('frame-', '')]();
  if (top === window) {
    let last;
    setInterval(() => {
      const env = [innerWidth, innerHeight, devicePixelRatio, matchMedia('(prefers-color-scheme: dark)').matches,
        navigator.onLine, navigator.userAgent.includes('iPhone') ? 'iPhone' : navigator.userAgent.split(' ').at(-1)].join();
      document.getElementById('env').textContent = 'env ' + env;
      if (env !== last) fetch('/env?' + (last = env)).catch(() => { last = undefined; });
    }, 100);
    // What the test asks the page to do by itself, as a page does while the Person has it.
    setInterval(async () => {
      const command = await (await fetch('/command')).text();
      if (command === 'view') {
        fetch('/view', { method: 'POST', body: JSON.stringify({ x: mozInnerScreenX, y: mozInnerScreenY, width: innerWidth, height: innerHeight }) });
      } else if (command === 'later') setTimeout(actions.data, 1500);
      else if (command) actions[command]();
    }, 200);
  }
`;

const buttons = (prefix: string, ...names: string[]) => names.map((name) => `<button id="${prefix}${name}">${name}</button>`).join(' ');

export interface View { x: number; y: number; width: number; height: number }

export async function devtoolsSite(t: TestContext) {
  /** The requests that reached the server, without the page's own reports. */
  const seen: string[] = [];
  const env: string[] = [];
  let command = '';
  let view: View | undefined;
  let port = 0;
  const server = createServer((request, response) => {
    const url = new URL(request.url!, 'http://site');
    const send = (status: number, type: string, body: string, headers = {}) =>
      response.writeHead(status, { 'Content-Type': type, ...headers }).end(body);
    if (url.pathname === '/command') {
      send(200, 'text/plain', command);
      command = '';
      return;
    }
    if (url.pathname === '/env') env.push(decodeURIComponent(url.search.slice(1)));
    else if (url.pathname === '/view') {
      let body = '';
      request.on('data', (chunk) => { body += chunk; });
      request.on('end', () => { view = JSON.parse(body); response.writeHead(204).end(); });
      return;
    } else seen.push(url.pathname);
    if (url.pathname === '/drop') return void request.socket.destroy();
    if (url.pathname === '/api') {
      return send(200, 'application/json', JSON.stringify({ access_token: 'tok-987654', items: 2 }),
        { 'Set-Cookie': 'sessionid=s3cr3tvalue; Path=/' });
    }
    if (url.pathname === '/data') return send(200, 'text/plain', 'from the server');
    if (url.pathname === '/moved') return send(302, 'text/plain', '', { Location: '/data' });
    if (url.pathname === '/frame') {
      return send(200, 'text/html', `<title>frame</title>${buttons('frame-', 'data', 'log')}<script>${script}</script>`);
    }
    if (url.pathname === '/' || url.pathname === '/mocked-page') {
      return send(200, 'text/html', `<!doctype html><title>devtools</title>${buttons('', 'api', 'data', 'moved', 'broken', 'log', 'written')}
        <p id="env"></p><iframe id="cross" src="http://localhost:${port}/frame" width="300" height="100"></iframe>
        <script>${script}</script>`);
    }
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
    seen,
    env,
    /** Has the page do something by itself. */
    tell(next: string) { command = next; },
    async view() {
      view = undefined;
      command = 'view';
      return until(async () => view, 'the page to report its place', t.signal);
    },
    /** How often a path reached the server. */
    count(path: string) { return seen.filter((entry) => entry === path).length; },
    reached(path: string, times = 1) {
      return until(async () => this.count(path) >= times || undefined, `${path} to reach the server ${times} times`, t.signal);
    },
    /** Waits for the page to report a view that `matches`. */
    sees(matches: (env: string) => boolean, description: string) {
      return until(async () => (env.length && matches(env.at(-1)!) ? env.at(-1) : undefined),
        `${description}; the page last saw ${env.at(-1)}`, t.signal);
    },
  };
}
