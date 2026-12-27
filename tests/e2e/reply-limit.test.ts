import assert from 'node:assert/strict';
import { readFile, stat, utimes } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { STATE_FOLDER_ENV } from '../../shared/identity.ts';
import { expectToolError } from './g1-tools.ts';
import { content, openPage, savedReplyNotice, type ToolReply } from './g2-tools.ts';
import { withHarness } from './harness.ts';

async function savedReply(reply: ToolReply, folder: string, limit = 20_000) {
  const texts = content(reply).flatMap((block) => block.type === 'text' ? [block.text] : []);
  const characters = texts.reduce((size, text) => size + text.length, 0);
  assert.ok(characters <= limit, `Expected at most ${limit} characters, got ${characters}`);
  const notice = texts.pop();
  const saved = savedReplyNotice.exec(notice ?? '');
  assert.ok(saved, `Expected a receipt for the saved reply, got ${notice?.slice(0, 250)}`);
  const path: string = JSON.parse(saved[2]);
  assert.equal(dirname(path), folder);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  return { texts, omitted: Number(saved[1]), path, full: await readFile(path, 'utf8') };
}

test('large MCP evaluate replies save the whole value and maxChars raises the limit', async () => {
  await withHarness({}, async (harness) => {
    const captures = join(harness.mcpServer.env[STATE_FOLDER_ENV], 'captures');
    const { call, reply } = await openPage(harness, 'Evaluate reply limit', harness.urls.main + '/results.html');
    const expected = { start: 'start of result', data: 'data '.repeat(7_000), end: 'end of result' };
    const expression = `(${JSON.stringify(expected)})`;
    const saved = await savedReply(await reply('evaluate', { expression }), captures);
    const actual = JSON.parse(saved.full);
    assert.deepEqual(actual, expected);
    assert.ok(saved.full === JSON.stringify(actual, null, 2), 'Expected indented JSON in the saved reply');
    const compact = JSON.stringify(actual);
    assert.ok(compact.startsWith(saved.texts[0]));
    assert.equal(saved.omitted, compact.length - saved.texts[0].length);
    const raised = content(await reply('evaluate', { expression, maxChars: 40_000 }));
    assert.deepEqual(raised, [{ type: 'text', text: compact }]);
    for (const maxChars of [999, 100_001, 1_000.5, '40000']) {
      expectToolError(await call('evaluate', { expression: '42', maxChars }), 'BAD_REQUEST');
    }
    const small = await savedReply(await reply('evaluate', { expression, maxChars: 1_000 }), captures, 1_000);
    assert.equal(small.full, saved.full);
  });
});

test('MCP limits console, network and snapshot replies while a script reads the whole result', async () => {
  await withHarness({}, async (harness) => {
    const captures = join(harness.mcpServer.env[STATE_FOLDER_ENV], 'captures');
    const { action, reply } = await openPage(harness, 'Page data reply limit', harness.urls.main + '/reply-size-console.html');

    await reply('evaluate', { expression: 'checkSchedule()' });
    const consoleReply = await savedReply(await reply('console', { level: 'warning', limit: 200 }), captures);
    const { entries } = JSON.parse(consoleReply.full);
    assert.equal(entries.length, 200);
    assert.match(entries[0].text, /Dispatch check 1:/);
    assert.match(entries[199].text, /Dispatch check 200:/);
    assert.ok(entries.every((entry: { stack?: { callFrames: unknown[] } }) => entry.stack?.callFrames.length));

    const token = 'private-network-fixture';
    const url = `/reply-size-api?token=${token}`;
    const fetchOrders = `fetch(${JSON.stringify(url)}).then(response => response.json())`;
    const evaluated = await savedReply(await reply('evaluate', { expression: fetchOrders }), captures);
    const orders = JSON.parse(evaluated.full);
    assert.equal(orders.orders.length, 250);
    assert.equal(orders.orders[249].order, 'Order 250');
    const { requests } = await action<{ requests: { requestId: string }[] }>('network', { urlIncludes: '/reply-size-api', status: 200 });
    assert.equal(requests.length, 1);
    const getRequest = { action: 'get', requestId: requests[0].requestId };
    const network = await savedReply(await reply('network', getRequest), captures);
    const inline = await action<{ url: string; body: { body: string; base64Encoded: boolean } }>('network', { ...getRequest, maxChars: 100_000 });
    assert.deepEqual(JSON.parse(network.full), inline);
    assert.doesNotMatch(network.full + network.texts.join(''), /private-network-fixture/);
    assert.ok(decodeURIComponent(inline.url).includes(`token=[redacted+${token.length}+chars]`));
    assert.equal(inline.body.base64Encoded, false);
    assert.deepEqual(JSON.parse(inline.body.body), orders);

    await action('navigate', { url: harness.urls.main + '/reply-size-table.html' });
    const options = { scope: 'full_page', maxLines: 5_000 };
    const snapshot = await savedReply(await reply('snapshot', options), captures);
    assert.match(snapshot.full, /heading "Dispatch queue"/);
    assert.match(snapshot.full, /rowheader "Order 500"/);
    assert.ok(snapshot.full.startsWith(snapshot.texts[0]));
    const run = await action<{ ok: boolean; result: unknown }>('run', {
      args: options,
      script: `const page = await snapshot(args); const { orders } = await evaluate(${JSON.stringify(fetchOrders)});
        return { lastRow: page.includes('rowheader "Order 500"'), length: page.length, lastOrder: orders.at(-1).order };`,
    });
    assert.equal(run.ok, true);
    assert.deepEqual(run.result, { lastRow: true, length: snapshot.full.length, lastOrder: 'Order 250' });
    const largeRun = await savedReply(await reply('run', { script: 'return "x".repeat(60_000);', maxChars: 40_000 }), captures, 40_000);
    assert.ok(largeRun.texts[0].length > 20_000);
    assert.equal(JSON.parse(largeRun.full).result, 'x'.repeat(60_000));
  });
});

test('MCP startup and saves remove old replies and keep screenshots and traces', async () => {
  await withHarness({}, async (harness) => {
    const captures = join(harness.mcpServer.env[STATE_FOLDER_ENV], 'captures');
    const { action, reply } = await openPage(harness, 'Reply file retention', harness.urls.main + '/results.html');
    const overLimit = () => reply('evaluate', { expression: '"x".repeat(21_000)' });
    const startup = await savedReply(await overLimit(), captures);
    const nextSave = await savedReply(await overLimit(), captures);
    await action('trace', { action: 'start' });
    const { savedTo: trace } = await action<{ savedTo: string }>('trace', { action: 'stop' });
    await reply('evaluate', { expression: `(() => {
      const canvas = document.createElement('canvas');
      canvas.id = 'capture-noise';
      canvas.width = canvas.height = 560;
      document.body.prepend(canvas);
      const context = canvas.getContext('2d');
      const pixels = context.createImageData(canvas.width, canvas.height);
      let state = 42;
      for (let i = 0; i < pixels.data.length; i += 4) {
        state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
        pixels.data.set([state & 255, state >>> 8 & 255, state >>> 16 & 255, 255], i);
      }
      context.putImageData(pixels, 0, 0);
    })()` });
    const { savedTo: screenshot } = await action<{ savedTo: string }>('screenshot', { format: 'png', target: '#capture-noise' });
    assert.equal(dirname(screenshot), captures);
    assert.equal(dirname(trace), captures);

    const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1_000);
    for (const file of [startup.path, screenshot, trace]) await utimes(file, old, old);
    const agent = new Client({ name: 'reply-cleanup', version: '1.0.0' });
    const transport = new StdioClientTransport({ ...harness.mcpServer, cwd: harness.directory, stderr: 'inherit' });
    try {
      await agent.connect(transport);
      assert.ok((await agent.listTools()).tools.length > 0);
      await assert.rejects(stat(startup.path), { code: 'ENOENT' });
      assert.ok((await stat(nextSave.path)).isFile());
      await utimes(nextSave.path, old, old);
      const fresh = await savedReply(await overLimit(), captures);
      await assert.rejects(stat(nextSave.path), { code: 'ENOENT' });
      for (const file of [fresh.path, screenshot, trace]) assert.ok((await stat(file)).isFile());
    } finally {
      await agent.close();
    }
  });
});
