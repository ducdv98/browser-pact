import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SpaceSummary } from '../../shared/protocol.ts';
import { expectToolError, toolResult, waitFor } from './g1-tools.ts';
import { withHarness } from './harness.ts';

test('two Agents create and list unfocused Spaces', async () => {
  await withHarness({ agents: 2 }, async ({ agents, callTool, person, urls }) => {
    const firstUrl = `${urls.main}/?space=first`;
    const first = toolResult<SpaceSummary & { tabId: number; windowId: number }>(
      await callTool(0, 'spaces_create', { name: ' First Space ', url: firstUrl }),
    );
    assert.equal(first.name, 'First Space');
    assert.equal(first.tabs[0]?.url, firstUrl);
    assert.equal((await person.window(first.windowId)).focused, false);
    assert.deepEqual((await person.tabsInWindow(first.windowId)).map(({ id }) => id), [first.tabId]);

    const second = toolResult<SpaceSummary & { tabId: number; windowId: number }>(
      await callTool(1, 'spaces_create', { name: 'Second Space' }),
    );
    assert.equal(second.tabs[0]?.url, 'about:blank');
    assert.equal((await person.window(second.windowId)).focused, false);
    assert.deepEqual((await person.tabsInWindow(second.windowId)).map(({ id }) => id), [second.tabId]);
    assert.notEqual(first.spaceId, second.spaceId);
    assert.notEqual(first.windowId, second.windowId);
    assert.notEqual(first.owner, second.owner);

    assert.equal(
      expectToolError(await callTool(1, 'spaces_create', { name: ' First Space ' }), 'SPACE_NAME_IN_USE'),
      'SPACE_NAME_IN_USE: A Space named “First Space” already exists; use its spaceId or pick another name.',
    );
    for (const name of ['', '   ']) {
      assert.equal(
        expectToolError(await callTool(0, 'spaces_create', { name }), 'BAD_REQUEST'),
        'BAD_REQUEST: Space name must not be empty.',
      );
    }
    assert.match(expectToolError(await callTool(0, 'spaces_create', {
      name: 'Local Space', url: 'view-source:file:///tmp/example.html',
    }), 'BAD_REQUEST'), /Serve a local folder over http instead/);

    for (const [index, own] of [first, second].entries()) {
      const list = toolResult<{ you: string; name: string; browser: { key: string }; spaces: SpaceSummary[] }>(
        await callTool(index, 'spaces_list'),
      );
      assert.equal(list.you, own.owner);
      assert.equal(list.name, own.ownerName);
      assert.ok(list.browser.key);
      assert.deepEqual(list.spaces.map(({ spaceId }) => spaceId), [first.spaceId, second.spaceId]);
      assert.deepEqual(list.spaces.map(({ control, ownerConnected }) => [control, ownerConnected]), [
        ['AGENT_CONTROL', true], ['AGENT_CONTROL', true],
      ]);
    }

    await agents[0].close();
    await waitFor(
      async () => toolResult<{ spaces: SpaceSummary[] }>(await callTool(1, 'spaces_list')).spaces[0],
      (space) => space?.control === 'USER_CONTROL' && !space.ownerConnected && space.userReason === 'agent-disconnected',
      'The disconnected Agent’s Space should return to the Person',
    );
  });
});
