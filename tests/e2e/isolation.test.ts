import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withHarness } from './harness.ts';
import { createSpace, expectToolError, toolResult } from './g1-tools.ts';

test('two Agents can use their own Spaces and cannot observe or operate inside each other’s Spaces', async () => {
  await withHarness({ agents: 2 }, async (harness) => {
    const firstUrl = `${harness.urls.main}/?space=first`;
    const secondUrl = `${harness.urls.main}/?space=second`;
    const first = await createSpace(harness, 0, 'First Space', firstUrl);
    const second = await createSpace(harness, 1, 'Second Space', secondUrl);
    assert.notEqual(first.spaceId, second.spaceId);
    assert.notEqual(first.tabId, second.tabId);

    const { callTool } = harness;
    for (const [agent, other] of [[0, second], [1, first]] as const) {
      expectToolError(await callTool(agent, 'browser_tabs', { action: 'list', spaceId: other.spaceId }), 'NOT_OWNER');
      expectToolError(await callTool(agent, 'browser_evaluate', {
        tabId: other.tabId, expression: 'document.title',
      }), 'NOT_OWNER');
      expectToolError(await callTool(agent, 'browser_cdp', {
        tabId: other.tabId, method: 'Page.getFrameTree',
      }), 'NOT_OWNER');
      expectToolError(await callTool(agent, 'browser_navigate', {
        tabId: other.tabId, url: `${harness.urls.main}/?cross-space-navigation`,
      }), 'NOT_OWNER');
      expectToolError(await callTool(agent, 'space_claim', { spaceId: other.spaceId }), 'NOT_OWNER');
      expectToolError(await callTool(agent, 'spaces_close', { spaceId: other.spaceId }), 'NOT_OWNER');
    }

    for (const [agent, own, ownUrl] of [[0, first, firstUrl], [1, second, secondUrl]] as const) {
      const result = toolResult<{ frameTree: { frame: { url: string } } }>(await callTool(agent, 'browser_cdp', {
        tabId: own.tabId, method: 'Page.getFrameTree',
      }));
      assert.equal(result.frameTree.frame.url, ownUrl);
    }
  });
});
