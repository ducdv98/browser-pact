import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test } from 'node:test';
import { content, savedReplyNotice } from './g2-tools.ts';
import { withHarness } from './harness.ts';

const baselineFile = new URL('reply-sizes-baseline.json', import.meta.url);

interface Measurement {
  scenario: string;
  call: string;
  characters: number;
}

function stableText(text: string) {
  // Preserve the reply's formatting and replace only run-specific values.
  return text.replace(/\bhttp:\/\/127\.0\.0\.1:\d+\b/g, 'http://127.0.0.1:8765')
    .replace(/("(?:spaceId|windowId|groupId|tabId|createdAt|ms|seq|latestSeq)":\s*)-?\d+\b/g, (_, key: string) => `${key}0`)
    .replace(/("(?:owner|requestId|scriptId)":\s*)"[^"\n]*"/g, '$1"0"');
}

test('MCP replies stay within 2% of the recorded character counts', { timeout: 120_000 }, async () => {
  const measurements: Measurement[] = [];
  function record(scenario: string, call: string, texts: string[]) {
    const characters = texts.reduce((total, text) => total + stableText(text).length, 0);
    measurements.push({ scenario, call, characters });
  }

  await withHarness({}, async ({ agents: [agent], callToolReply, urls }) => {
    const instructions = agent.getInstructions();
    assert.ok(instructions, 'Expected server instructions');
    record('MCP setup', 'initialize (instructions)', [instructions]);
    const tools = await agent.listTools();
    assert.ok(tools.tools.length > 0);
    record('MCP setup', 'tools/list', [JSON.stringify(tools)]);

    async function call(scenario: string, name: string, args: Record<string, unknown>) {
      const label = typeof args.action === 'string' ? `${name} ${args.action}` : name;
      const reply = await callToolReply(0, name, args);
      const blocks = content(reply).map((block) => {
        assert.equal(block.type, 'text', `${scenario} / ${label} should return text`);
        return block.text as string;
      });
      const structured = reply.structuredContent;
      record(scenario, label, structured === undefined ? blocks : [...blocks, JSON.stringify(structured)]);
      const saved = savedReplyNotice.exec(blocks.at(-1) ?? '');
      if (saved) return [await readFile(JSON.parse(saved[2]), 'utf8')];
      return blocks;
    }

    const [space] = await call('MCP setup', 'spaces_create', { name: 'Reply sizes' });
    const { tabId } = JSON.parse(space);
    assert.ok(Number.isInteger(tabId), 'Expected a managed tab');
    const navigate = (scenario: string, path: string) => call(scenario, 'browser_navigate', { tabId, url: urls.main + path });

    for (const [scenario, path, heading] of [
      ['Long table', '/reply-size-table.html', 'Dispatch queue'],
      ['App page', '/reply-size-app.html', 'Dispatch workspace'],
    ]) {
      await navigate(scenario, path);
      const [snapshot] = await call(scenario, 'browser_snapshot', { tabId, scope: 'full_page' });
      assert.ok(snapshot.includes(`heading "${heading}"`), `${scenario} should show its heading`);
    }

    await navigate('Noisy console', '/reply-size-console.html');
    await call('Noisy console', 'browser_evaluate', { tabId, expression: 'checkSchedule()' });
    const [consoleReply] = await call('Noisy console', 'browser_console', { tabId, level: 'warning', limit: 200 });
    const { entries } = JSON.parse(consoleReply);
    assert.equal(entries.length, 200, 'Expected all 200 warnings');
    assert.ok(entries.every((entry: { stack?: { callFrames: unknown[] } }) => entry.stack?.callFrames.length),
      'Expected a stack with each warning');

    const apiPath = '/reply-size-api';
    await call('Large API response', 'browser_network', { tabId, action: 'clear' });
    const [evaluated] = await call('Large API response', 'browser_evaluate', {
      tabId, expression: `fetch(${JSON.stringify(apiPath)}).then(response => response.json())`,
    });
    assert.ok(evaluated.includes('Order 250'), 'Expected the large API response from browser_evaluate');
    const [listed] = await call('Large API response', 'browser_network', {
      tabId, action: 'list', urlIncludes: apiPath, status: 200,
    });
    const { requests } = JSON.parse(listed);
    assert.equal(requests.length, 1, 'Expected one successful API request');
    const [network] = await call('Large API response', 'browser_network', {
      tabId, action: 'get', requestId: requests[0].requestId,
    });
    assert.ok(network.includes('Order 250'), 'Expected the large API response from browser_network get');

    await navigate('Form flow', '/results.html');
    const [selection, selectedPage] = await call('Form flow', 'browser_select', {
      tabId, target: '#shipping', values: 'Next day', force: false, snapshot: true, snapshotScope: 'full_page',
    });
    assert.match(selection, /express/);
    assert.match(selectedPage, /Shipping/);
    const [receipt, savedPage] = await call('Form flow', 'browser_click', {
      tabId, target: '#save', button: 'left', clickCount: 1, waitForText: 'Order saved',
      waitTimeoutMs: 30_000, snapshot: true, snapshotScope: 'full_page',
    });
    assert.match(receipt, /Save order/);
    assert.match(savedPage, /Order saved/);
  });

  if (process.env.UPDATE_REPLY_SIZE_BASELINE === '1') {
    await writeFile(baselineFile, JSON.stringify(measurements, null, 2) + '\n');
    return;
  }

  const baseline: Measurement[] = JSON.parse(await readFile(baselineFile, 'utf8'));
  const calls = (rows: Measurement[]) => rows.map(({ scenario, call }) => `${scenario} / ${call}`);
  assert.deepEqual(calls(measurements), calls(baseline), 'Recorded scenarios and calls should match the test');
  const regressions = measurements.flatMap(({ scenario, call, characters }, index) => {
    const recorded = baseline[index].characters;
    return characters * 100 <= recorded * 102 ? [] : [
      `${scenario} / ${call}: ${characters} characters exceeds the recorded ${recorded} by more than 2%`,
    ];
  });
  assert.ok(regressions.length === 0, regressions.join('\n'));
});
