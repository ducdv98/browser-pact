import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import type { SpaceSummary } from '../../shared/protocol.ts';
import { firefoxHarness } from './harness.ts';

/**
 * A page with frames of another origin that are still loading: each has asked for things that are never answered, and
 * makes frames of its own that do the same. `?leave=` navigates away that many milliseconds after the frames are made.
 */
async function loadingFrames(t: Parameters<typeof firefoxHarness>[0]) {
  const server = createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url!, 'http://page');
    const port = (server.address() as { port: number }).port;
    const html = (body: string) => response.writeHead(200, { 'Content-Type': 'text/html' }).end(body);
    if (pathname === '/never') return;
    if (pathname === '/next') return html('<title>next</title>next');
    if (pathname === '/frame') {
      return void setTimeout(() => html('<img src="/never?img"><script>fetch("/never?fetch")</script>' +
        '<iframe src="/never?inner"></iframe><script src="/never?script"></script>'), Number(searchParams.get('ms')));
    }
    const leave = searchParams.get('leave');
    html('<title>outer</title>' +
      Array.from({ length: 6 }, (_, i) => `<iframe src="http://localhost:${port}/frame?ms=${i % 3}"></iframe>`).join('') +
      (leave === null ? '' : `<script>setTimeout(() => location.href = '/next', ${Number(leave)})</script>`));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  return (path: string) => `http://127.0.0.1:${(server.address() as { port: number }).port}${path}`;
}

test('requests of frames that a navigation takes away do not stay pending', { timeout: 120_000 }, async (t) => {
  const url = await loadingFrames(t);
  const harness = await firefoxHarness(t);
  const agent = await harness.agent('Frames');
  async function call<T = any>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const reply = await agent.call(name, args);
    assert.equal(reply.isError, false, `${name}: ${reply.text}`);
    return JSON.parse(reply.text) as T;
  }
  const { tabId } = await call<SpaceSummary & { tabId: number }>('spaces_create', { name: 'Frames' });

  for (const leave of [5, 60, 150, 400]) {
    await call('browser_navigate', { tabId, url: url('/next') });
    await call('browser_network', { tabId, clear: true });
    await call('browser_evaluate', { tabId, expression: `location.href = ${JSON.stringify(url(`/outer?leave=${leave}`))}` });
    await call('browser_wait', { tabId, urlIncludes: '/next', timeoutMs: 10_000 });
    await call('browser_wait', { tabId, networkIdleMs: 300, timeoutMs: 5_000 });
    const { requests } = await call<{ requests: { url: string; status: number | string }[] }>('browser_network', { tabId });
    assert.deepEqual(requests.filter((entry) => entry.status === 'pending'), [], `left after ${leave} ms`);
  }
});
