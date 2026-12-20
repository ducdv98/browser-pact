import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSpace, expectToolError, toolResult, waitFor } from './g1-tools.ts';
import { withHarness } from './harness.ts';

import { dockOn } from './person.ts';

test('the Shield blocks page input and the Dock accepts only trusted actions', async () => {
  await withHarness({}, async (harness) => {
    const { callTool, person, urls } = harness;
    const { spaceId, tabId } = await createSpace(harness, 0, 'Control', urls.main);
    const tab = await person.connectTab(tabId);
    const dock = dockOn(tab);
    const readSpace = async () => toolResult<{ spaces: { spaceId: number; control: string; owner: string | null }[] }>(
      await callTool(0, 'spaces_list')).spaces.find((space) => space.spaceId === spaceId);
    const evaluate = () => callTool(0, 'browser_evaluate', { tabId, expression: 'document.title' });
    const pageButton = await tab.evaluate<{ x: number; y: number }>(`(() => {
      const box = document.querySelector('button').getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    })()`);
    const output = () => tab.evaluate("document.querySelector('output').value");
    const prepareInput = () => tab.evaluate(`(() => {
      let input = document.querySelector('input');
      if (!input) {
        input = document.createElement('input');
        document.body.append(input);
      }
      input.value = '';
      input.focus();
    })()`);
    const type = () => tab.keys({ key: 'a', code: 'KeyA', text: 'a' });
    const input = () => tab.evaluate("document.querySelector('input').value");

    const { nodeId } = await dock.button('Take over');
    const { object } = await tab.command<{ object: { objectId: string } }>('DOM.resolveNode', { nodeId });
    await tab.command('Runtime.callFunctionOn', {
      objectId: object.objectId, functionDeclaration: 'function () { this.click(); }',
    });
    assert.equal((await readSpace())?.control, 'AGENT_CONTROL');

    await prepareInput();
    await type();
    assert.equal(await input(), '');
    await tab.click(pageButton);
    assert.equal(await output(), '');

    const grip = await dock.find((node) => node.attributes?.includes('grip') === true);
    assert.ok(grip);
    const from = await dock.center(grip);
    await tab.drag(from, { x: 1, y: from.y });
    const tucked = () => dock.find((node) => node.localName === 'aside' && node.attributes?.includes('dock tucked') === true);
    assert.ok(await tucked(), 'Dragging to the left edge should tuck the Dock');
    await person.navigateTab(tabId, `${urls.main}?dock=persisted`);
    await waitFor(() => tab.evaluate('location.search'), (search) => search === '?dock=persisted',
      'The new document should commit');
    await waitFor(tucked, Boolean, 'The new document should restore the tucked Dock');
    await dock.click('Controls');

    await dock.click('Pause');
    await dock.button('Resume');
    assert.equal((await readSpace())?.control, 'AGENT_PAUSED');
    await tab.click(pageButton);
    assert.equal(await output(), '');

    // A paused Space holds browser commands in its queue until a Person action resolves them.
    const pending = evaluate();
    await dock.click('Stop');
    expectToolError(await pending, 'STOPPED');
    await waitFor(readSpace, (space) => space?.control === 'STOPPED' && space.owner === null,
      'Stop should clear ownership');
    expectToolError(await evaluate(), 'STOPPED');
  });
});

test('Take over rejects outstanding work and Give back returns control to the Owner', async () => {
  await withHarness({}, async (harness) => {
    const { callTool, person, urls } = harness;
    const { spaceId, tabId } = await createSpace(harness, 0, 'Give back', urls.main);
    const tab = await person.connectTab(tabId);
    const dock = dockOn(tab);
    const evalTool = (expression: string) => callTool(0, 'browser_evaluate', { tabId, expression });
    const inFlight = evalTool('new Promise(() => { window.evaluationStarted = true; })');
    await waitFor(() => tab.evaluate('window.evaluationStarted'), Boolean, 'The first Agent command should be running');
    const queued = evalTool('window.queuedCommandRan = true');

    await dock.click('Take over');
    expectToolError(await inFlight, 'USER_IN_CONTROL');
    expectToolError(await queued, 'USER_IN_CONTROL');
    expectToolError(await callTool(0, 'space_claim', { spaceId }), 'USER_IN_CONTROL');
    expectToolError(await callTool(0, 'space_release', { spaceId }), 'USER_IN_CONTROL');
    expectToolError(await evalTool('2 + 2'), 'USER_IN_CONTROL');
    assert.equal(await tab.evaluate('window.queuedCommandRan'), undefined);

    const point = await tab.evaluate<{ x: number; y: number }>(`(() => {
      const box = document.querySelector('button').getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    })()`);
    await dock.button('Give back');
    await tab.click(point);
    assert.equal(await tab.evaluate("document.querySelector('output').value"), 'trusted click');
    await tab.evaluate("document.querySelector('output').value = ''");

    await dock.click('Give back');
    const control = toolResult<{ inControl: boolean }>(await callTool(0, 'space_wait_for_control', { spaceId, timeoutMs: 1000 }));
    assert.equal(control.inControl, true);
    assert.equal(await evalTool('2 + 2'), 4);
    await dock.button('Take over');
    await tab.click(point);
    assert.equal(await tab.evaluate("document.querySelector('output').value"), '');
  });
});
