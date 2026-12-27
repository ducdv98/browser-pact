import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test } from 'node:test';
import { content, openPage, savedReplyNotice, textBlock } from './g2-tools.ts';
import { withHarness } from './harness.ts';

const baselineFile = new URL('reply-sizes-baseline.json', import.meta.url);

interface Measurement {
  scenario: string;
  call: string;
  characters: number;
  snapshotCharacters?: number;
}

function stableText(text: string) {
  // Preserve the reply's formatting and replace only run-specific values.
  return text.replace(/\bhttp:\/\/127\.0\.0\.1:\d+\b/g, 'http://127.0.0.1:8765')
    .replace(/("(?:spaceId|windowId|groupId|tabId|createdAt|ms|seq|latestSeq)":\s*)-?\d+\b/g, (_, key: string) => `${key}0`)
    .replace(/("(?:owner|requestId|scriptId)":\s*)"[^"\n]*"/g, '$1"0"');
}

test('a collapsed table row can be found with root and clicked by ref', async () => {
  await withHarness({}, async (harness) => {
    const url = harness.urls.main + '/reply-size-table.html';
    const { reply } = await openPage(harness, 'Collapsed rows', url);
    await reply('evaluate', { expression: `(() => {
      const rows = [...document.querySelectorAll('tbody tr')];
      rows.slice(40).forEach(row => row.remove());
      rows[29].addEventListener('click', () => document.querySelector('h1').textContent = 'Opened order 30');
    })()` });

    const compact = textBlock(await reply('snapshot', { scope: 'full_page' }));
    const root = /17 rows omitted[^\n]*root[^\n]*(@\d+)/.exec(compact)?.[1];
    assert.ok(root, 'Expected a ref to expand the omitted rows');
    assert.match(compact, /rowheader "Order 20"/);
    assert.match(compact, /rowheader "Order 38"/);
    assert.doesNotMatch(compact, /rowheader "Order 30"/);

    const expanded = textBlock(await reply('snapshot', { scope: 'full_page', root }));
    const row = /- row(?: "[^"]*")? (@\d+)\n + - rowheader "Order 30"/.exec(expanded)?.[1];
    assert.ok(row, 'Expected a ref for Order 30 in the expanded snapshot');
    assert.doesNotMatch(expanded, /rows omitted/);

    const run = await reply('run', {
      script: `const page = await snapshot({ scope: 'full_page' });
        return page.includes('rowheader "Order 30"') && !page.includes('rows omitted');`,
      snapshot: true, snapshotScope: 'full_page',
    });
    assert.equal(JSON.parse(textBlock(run)).result, true);
    assert.match(textBlock(run, 1), /17 rows omitted/);

    const wait = await reply('wait', { text: 'Dispatch queue', snapshot: true, snapshotScope: 'full_page' });
    assert.match(textBlock(wait, 1), /17 rows omitted/);

    const click = await reply('click', { target: row, snapshot: true, snapshotScope: 'full_page', waitForText: 'Opened order 30' });
    const clicked = textBlock(click, 1);
    assert.match(clicked, /heading "Opened order 30"/);
    assert.match(clicked, /17 rows omitted/);

    const navigation = await reply('navigate', { reload: true, snapshot: true, snapshotScope: 'full_page' });
    const fullTableRoot = /477 rows omitted.*root="(@\d+)".*scope: "full_page"/.exec(textBlock(navigation, 1))?.[1];
    assert.ok(fullTableRoot, 'Expected the full-page omission hint after navigation');
    const rootedRun = await reply('run', {
      args: { root: fullTableRoot },
      script: `const page = await snapshot({ scope: 'full_page', root: args.root });
        return page.includes('rowheader "Order 500"');`,
    });
    assert.equal(JSON.parse(textBlock(rootedRun)).result, true);
  });
});

test('MCP replies stay within 2% of the recorded character counts', { timeout: 120_000 }, async () => {
  const measurements: Measurement[] = [];
  function record(scenario: string, call: string, texts: string[]) {
    const characters = texts.reduce((total, text) => total + stableText(text).length, 0);
    const measurement: Measurement = { scenario, call, characters };
    measurements.push(measurement);
    return measurement;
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
      const measurement = record(scenario, label, structured === undefined ? blocks : [...blocks, JSON.stringify(structured)]);
      const saved = savedReplyNotice.exec(blocks.at(-1) ?? '');
      const result = saved ? [await readFile(JSON.parse(saved[2]), 'utf8')] : blocks;
      if (name === 'browser_snapshot') measurement.snapshotCharacters = stableText(result[0]).length;
      return result;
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
      if (scenario === 'Long table') {
        assert.match(snapshot, /rowheader "Order 1"/);
        assert.match(snapshot, /477 rows omitted.*root="@\d+"/);
        assert.match(snapshot, /rowheader "Order 500"/);
        assert.doesNotMatch(snapshot, /rowheader "Order 250"/);
      } else {
        assert.match(snapshot, /link "View order 1" @\d+ \[href=[^\]\n]{80}…\]/);
        assert.match(snapshot, /link "View receipt for order 80"/);
      }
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
  const regressions = measurements.flatMap(({ scenario, call, characters, snapshotCharacters }, index) => {
    const recorded = baseline[index].characters;
    const recordedSnapshot = baseline[index].snapshotCharacters;
    const problems = [];
    if (characters * 100 > recorded * 102) {
      problems.push(`${scenario} / ${call}: ${characters} characters exceeds the recorded ${recorded} by more than 2%`);
    }
    if (snapshotCharacters !== undefined) {
      assert.ok(recordedSnapshot !== undefined, `Expected a complete snapshot measurement for ${scenario}`);
      if (snapshotCharacters * 100 > recordedSnapshot * 102) {
        problems.push(`${scenario} / ${call}: complete snapshot of ${snapshotCharacters} characters exceeds the recorded ${recordedSnapshot} by more than 2%`);
      }
    }
    return problems;
  });
  assert.ok(regressions.length === 0, regressions.join('\n'));
});
