import assert from 'node:assert/strict';
import { test } from 'node:test';
import { expectToolError, toolResult, waitFor } from './g1-tools.ts';
import { center, openPage, snapshotRef, textBlock } from './g2-tools.ts';
import { withHarness } from './harness.ts';

test('stitches nested frames and resolves stable refs, loose and exact text, CSS, XPath, and open shadow roots', async () => {
  await withHarness({}, async (harness) => {
    const nested = `${harness.urls.extra2}/frame.html?name=remote-inner`;
    const cross = `${harness.urls.localhost}/frame.html?${new URLSearchParams({ name: 'cross', nestedUrl: nested })}`;
    const url = `${harness.urls.main}/ambiguous.html?${new URLSearchParams({ cross })}`;
    const { page, call, action, reply } = await openPage(harness, 'Nested frame selectors', url);
    const snapshot = textBlock(await reply('snapshot', { scope: 'full_page' }));
    const crossRef = snapshotRef(snapshot, 'button', 'cross frame choice');
    const innerRef = snapshotRef(snapshot, 'button', 'inner frame choice');
    assert.match(snapshot, /- iframe @\d+\n +(?:- heading "cross frame heading"|- button "cross frame choice")/);
    assert.match(snapshot, /remote-inner frame heading/);
    assert.doesNotMatch(snapshot, /private password|Take over/);

    const second = textBlock(await reply('snapshot', { scope: 'full_page' }));
    assert.equal(snapshotRef(second, 'button', 'cross frame choice'), crossRef);
    assert.equal(snapshotRef(second, 'button', 'inner frame choice'), innerRef);
    const crossTree = textBlock(await reply('snapshot', { root: '#cross' }));
    assert.match(crossTree, /remote-inner frame heading/);
    assert.doesNotMatch(crossTree, /- heading "Match lab"/);

    const { frames } = await action<{ frames: {
      frameId: string; parentFrameId?: string; sessionId?: string; name: string; owner: string; ownerElement: string;
    }[] }>('frames');
    const remote = frames.find((frame) => frame.name === 'cross');
    const nestedRemote = frames.find((frame) => frame.name === 'remote-inner');
    assert.ok(remote?.sessionId);
    assert.ok(nestedRemote?.sessionId);
    assert.equal(nestedRemote.parentFrameId, remote.frameId);
    assert.match(remote.owner, /^@\d+$/);
    assert.match(remote.ownerElement, /iframe.*cross/);
    assert.match(textBlock(await reply('snapshot', { root: remote.owner })), /cross frame choice/);

    for (const target of ['text=file', 'text="File"', 'text=see ALL orders', 'xpath=//button[@id="file-menu"]', 'css=#shadow-choice']) {
      await action('click', { target });
    }
    assert.deepEqual(await page.evaluate('activated'), ['file', 'file', 'spacing', 'file-menu', 'shadow-choice']);
    expectToolError(await call('click', { target: 'text="file"' }), 'ELEMENT_NOT_FOUND');

    await action('click', { target: '.shared:is([hidden], #same-choice)' });
    assert.equal(await page.evaluate('document.querySelector("#shadow").shadowRoot.querySelector("iframe").contentDocument.querySelector("output").value'),
      'same activated');
    await action('click', { target: innerRef });
    assert.equal(await page.evaluate(`document.querySelector("#shadow").shadowRoot.querySelector("iframe")
      .contentDocument.querySelector("iframe").contentDocument.querySelector("output").value`), 'inner activated');
    await action('click', { target: crossRef });
    assert.equal(await call('evaluate', { frameId: remote.frameId, expression: 'document.querySelector("output").value' }), 'cross activated');
    await action('type', { target: '#remote-inner-editor', text: 'Nested text', slowly: true });
    assert.equal(await call('evaluate', { frameId: nestedRemote.frameId, expression: 'document.querySelector("input").value' }), 'Nested text');
  });
});

test('reports ambiguity across frames and never names field or password values', async () => {
  await withHarness({}, async (harness) => {
    const { call } = await openPage(harness, 'Ambiguous selectors', `${harness.urls.main}/ambiguous.html`);
    const error = expectToolError(await call('click', { target: '.match' }), 'ELEMENT_AMBIGUOUS');
    assert.match(error, /\.match matched 8 elements; make it unique/);
    assert.match(error, /Top match/);
    assert.doesNotMatch(error, /private first value|private password|Secret phrase|Overflow candidate|Frame match/);

    for (const target of ['button:visible', 'button >> nth=0', '//button']) {
      const unsupported = expectToolError(await call('click', { target }), 'BAD_REQUEST');
      assert.match(unsupported, /text=|css=|xpath=|browser_snapshot/);
    }
  });
});

test('does pointer and HTML5 drags in the top and child documents, refuses a cross-site drop, then restores Person drags', async () => {
  await withHarness({}, async (harness) => {
    const cross = `${harness.urls.localhost}/drag.html?name=cross`;
    const { page, call, action, spaceId } = await openPage(harness, 'Frame drags',
      `${harness.urls.main}/drag.html?${new URLSearchParams({ child: '1', cross })}`);
    const receipt = await action<{ kind: string }>('drag', { from: '#pointer', to: '#drop' });
    assert.equal(receipt.kind, 'pointer');
    assert.deepEqual(await page.evaluate('drags'), ['pointer']);
    assert.equal((await action<{ kind: string }>('drag', { from: '#native', to: '#drop' })).kind, 'html5');
    assert.deepEqual(await page.evaluate('drags'), ['pointer', 'Native card']);

    for (const [from, kind] of [['#same-pointer', 'pointer'], ['#same-native', 'html5']]) {
      assert.equal((await action<{ kind: string }>('drag', { from, to: '#same-drop' })).kind, kind);
    }
    const inside = () => page.evaluate('document.querySelector("#same-drag").contentWindow.drags');
    assert.deepEqual(await inside(), ['pointer', 'Native card']);
    expectToolError(await call('drag', { from: '#native', to: '#cross-drop' }), 'ELEMENT_NOT_ACTIONABLE');

    const { frames } = await action<{ frames: { name: string; url: string; frameId: string }[] }>('frames');
    const child = frames.find((frame) => frame.url === cross);
    assert.ok(child);
    assert.deepEqual(await call('evaluate', { frameId: child.frameId, expression: 'drags' }), []);

    toolResult(await harness.callTool(0, 'space_handoff', { spaceId, reason: 'Drag a card' }));
    await page.drag(await center(page, '#native'), await center(page, '#drop'), 'html5');
    await waitFor(() => page.evaluate('drags'), (value) => Array.isArray(value) && value.length === 3, 'The Person should be able to drag');
    assert.deepEqual(await page.evaluate('drags'), ['pointer', 'Native card', 'Native card']);
  });
});
