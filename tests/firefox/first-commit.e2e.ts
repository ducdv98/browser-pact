import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { SpaceSummary } from '../../shared/protocol.ts';
import { firefoxHarness } from './harness.ts';

async function setup(t: TestContext) {
  const server = createServer((request, response) => {
    if (request.url === '/nothing') return void setTimeout(() => response.writeHead(204).end(), 500);
    if (request.url === '/file') {
      return void response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="kept.bin"' }).end('kept');
    }
    setTimeout(() => response.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><title>Late</title><p>Arrived'), 4_000);
  });
  server.listen(0);
  await once(server, 'listening');
  t.after(() => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const harness = await firefoxHarness(t);
  const agent = await harness.agent('Opener');
  async function create(name: string, path: string) {
    const started = performance.now();
    const reply = await agent.call('spaces_create', { name, url: url + path });
    assert.equal(reply.isError, false, reply.text);
    return { ms: performance.now() - started, ...JSON.parse(reply.text) as SpaceSummary & { tabId: number } };
  }
  return { url, agent, create };
}

test('A Space opened at a page is returned once that page is there, however late', { timeout: 90_000 }, async (t) => {
  const { url, agent, create } = await setup(t);
  const { tabId, tabs } = await create('Late', '/late');
  assert.equal(tabs[0].url, `${url}/late`);
  assert.match((await agent.call('browser_snapshot', { tabId })).text, /title: Late/);
});

for (const [what, path] of [['an empty reply', '/nothing'], ['a download', '/file']]) {
  test(`A Space opened at what turns out to be ${what} is returned with its blank tab`, { timeout: 90_000 }, async (t) => {
    const { agent, create } = await setup(t);
    // Once first, so that what starting Firefox takes is not counted.
    await create('First', '/late');
    const { ms, tabId, tabs } = await create('Nothing', path);
    assert.ok(ms < 15_000, `${Math.round(ms)} ms`);
    assert.equal(tabs[0].url, 'about:blank');
    assert.equal(tabs[0].tabId, tabId);
    const { spaces } = JSON.parse((await agent.call('spaces_list')).text) as { spaces: SpaceSummary[] };
    assert.deepEqual(spaces.map(({ name }) => name), ['First', 'Nothing']);
  });
}
