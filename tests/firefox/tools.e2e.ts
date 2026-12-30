import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { SpaceSummary } from '../../shared/protocol.ts';
import { firefoxHarness } from './harness.ts';

const LEFT_OUT = ['browser_cdp', 'browser_events', 'browser_trace', 'browser_debug', 'browser_record'];

const page = `<title>Tools</title>
<button id="button" onclick="document.title = 'clicked'">Button</button>
<input id="field" aria-label="Field"><select id="select"><option>one</option><option>two</option></select>
<div id="source" style="width:40px;height:40px;background:#c00"></div><div id="target" style="width:40px;height:40px;background:#0c0"></div>
<input id="file" type="file"><button id="ask" onclick="setTimeout(() => confirm('sure?'))">Ask</button>
<a id="get" href="/download">Get</a>`;

test('every tool is listed; the five left-out tools refuse clearly and the other 36 work', { timeout: 180_000 }, async (t) => {
  const server = createServer((request, response) => {
    if (request.url === '/download') response.writeHead(200, { 'Content-Disposition': 'attachment; filename="a.txt"' }).end('a');
    else response.writeHead(200, { 'Content-Type': 'text/html' }).end(page);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const url = `http://127.0.0.1:${address.port}/`;

  const harness = await firefoxHarness(t);
  const agent = await harness.agent('Claude Code');
  const listed = (await agent.tools()).tools.map(({ name }) => name);
  assert.equal(listed.length, 41);
  const called = new Set<string>();
  async function call<T = any>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    called.add(name);
    const reply = await agent.call(name, args);
    assert.equal(reply.isError, false, `${name}: ${reply.text}`);
    return (reply.text.startsWith('{') ? JSON.parse(reply.text) : reply.text) as T;
  }

  // Before Firefox runs, and without arguments, a left-out tool still says why.
  for (const name of LEFT_OUT) {
    for (const args of [{}, { tabId: 1, action: 'start', method: 'Page.getFrameTree' }]) {
      const reply = await agent.call(name, args);
      assert.equal(reply.isError, true, name);
      assert.match(reply.text, new RegExp(`^UNSUPPORTED: ${name} is not available in Firefox\\b`), name);
    }
    called.add(name);
  }
  const space = await call<SpaceSummary & { tabId: number }>('spaces_create', { name: 'Tools', url });
  const { spaceId, tabId } = space;
  const capabilities = await call('browser_capabilities', { tabId });
  assert.deepEqual([...capabilities.unavailableTools].sort(), [...LEFT_OUT].sort());
  assert.equal(capabilities.inputGate, false);
  await call('spaces_list');
  await call('spaces_rename', { spaceId, name: 'Renamed' });
  await call('spaces_switch', { spaceId });
  await call('space_status', { spaceId, text: 'working' });
  await call('space_mark_error', { spaceId, message: 'failed' });
  await call('space_handoff', { spaceId, reason: 'sign in' });
  await call('space_resume', { spaceId });
  assert.equal((await call('space_wait_for_control', { spaceId, timeoutMs: 0 })).inControl, true);
  await call('space_release', { spaceId });
  await call('space_claim', { spaceId });
  const extra = await call<{ tabId: number }>('browser_tabs', { action: 'new', spaceId, url });
  await call('browser_tabs', { action: 'close', tabId: extra.tabId });

  called.add('browser_navigate');
  const navigated = await agent.call('browser_navigate', { tabId, url, snapshot: true });
  assert.equal(navigated.isError, false, navigated.text);
  assert.equal(JSON.parse(navigated.text).loaded, true);
  assert.match(navigated.content[1].text!, /button "Button"/);
  await call('browser_snapshot', { tabId });
  await call('browser_frames', { tabId });
  await call('browser_click', { tabId, target: '#button', button: 'left', clickCount: 1 });
  await call('browser_hover', { tabId, target: '#button' });
  await call('browser_type', { tabId, target: '#field', text: 'abc' });
  await call('browser_press', { tabId, keys: 'Tab', repeat: 1 });
  await call('browser_select', { tabId, target: '#select', values: 'two', force: false });
  await call('browser_scroll', { tabId });
  await call('browser_drag', { tabId, from: '#source', to: '#target' });
  // Not in the state folder, which the host file rules keep from Agents.
  const folder = await mkdtemp(join(tmpdir(), 'bp-tools-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, 'upload.txt');
  await writeFile(file, 'x');
  await call('browser_upload', { tabId, target: '#file', files: [file] });
  await call('browser_click', { tabId, target: '#ask', button: 'left', clickCount: 1 });
  await call('browser_dialog', { tabId, accept: true });
  await call('browser_click', { tabId, target: '#get', button: 'left', clickCount: 1 });
  await call('browser_downloads', { spaceId, action: 'wait' });
  await call('browser_screenshot', { tabId, format: 'png' });
  await call('browser_evaluate', { tabId, expression: 'document.title' });
  await call('browser_wait', { tabId, selector: '#button', snapshot: true });
  await call('browser_network', { tabId });
  await call('browser_console', { tabId });
  await call('browser_intercept', { tabId, action: 'add', urlPattern: '*/blocked', block: true });
  await call('browser_emulate', { tabId, colorScheme: 'dark' });
  await call('browser_run', { tabId, script: 'return 1;' });
  await call('browser_report', { tabId, action: 'start', title: 'All tools' });
  await call('spaces_close', { spaceId });

  assert.deepEqual(listed.filter((name) => !called.has(name)), []);
  assert.equal(listed.filter((name) => !LEFT_OUT.includes(name)).length, 36);
});
