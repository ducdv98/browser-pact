import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withHarness } from './harness.ts';
import { createSpace, expectToolError, toolResult, waitFor } from './g1-tools.ts';

test('closing a Space closes its Agent tabs and window', async () => {
  await withHarness({}, async (harness) => {
    const { callTool, person, urls } = harness;
    const { spaceId, tabId, windowId } = await createSpace(harness, 0, 'Agent tabs', urls.main);
    toolResult(await callTool(0, 'browser_tabs', { action: 'new', spaceId, url: urls.main }));
    const tabs = await person.tabsInWindow(windowId);
    assert.equal(tabs.length, 2);
    assert.ok(tabs.some((tab) => tab.id === tabId));

    const result = toolResult<{ closed: boolean }>(await callTool(0, 'spaces_close', { spaceId }));
    assert.equal(result.closed, true);
    await waitFor(() => person.tabsInWindow(windowId), (tabs) => tabs.length === 0, 'The Space window still has tabs');
    const { spaces } = toolResult<{ spaces: { spaceId: number }[] }>(await callTool(0, 'spaces_list'));
    assert.ok(spaces.every((space) => space.spaceId !== spaceId));
  });
});

test('closing a Space with a Person-opened tab releases it and keeps that tab', async () => {
  await withHarness({}, async (harness) => {
    const { callTool, person, urls } = harness;
    const { spaceId, windowId } = await createSpace(harness, 0, 'Mixed tabs', urls.main);
    const url = `${urls.main}/?opened-by-person`;
    const personTabId = await person.openTab(windowId, url);
    await waitFor(() => person.tabsInWindow(windowId), (tabs) => (
      tabs.some((tab) => tab.id === personTabId && tab.url === url && tab.status === 'complete')
    ), 'The Person-opened tab did not load');

    const result = toolResult<{ closed: boolean; released: boolean }>(await callTool(0, 'spaces_close', { spaceId }));
    assert.equal(result.closed, false);
    assert.equal(result.released, true);
    const remaining = await person.tabsInWindow(windowId);
    assert.equal(remaining.find(({ id }) => id === personTabId)?.url, url);
    const { spaces } = toolResult<{ spaces: { spaceId: number; owner: string | null; userReason: string }[] }>(
      await callTool(0, 'spaces_list'),
    );
    const released = spaces.find((space) => space.spaceId === spaceId);
    assert.equal(released?.owner, null);
    assert.equal(released?.userReason, 'released');
  });
});

test('closing the last Agent tab as the Person ends the Space with SPACE_CLOSED', async () => {
  await withHarness({}, async (harness) => {
    const { callTool, person, urls } = harness;
    const { spaceId, tabId, windowId } = await createSpace(harness, 0, 'Person closes last tab', urls.main);
    const personTabId = await person.openTab(windowId, `${urls.main}/?keep-open`);
    toolResult(await callTool(0, 'space_handoff', { spaceId, reason: 'Check the page' }));

    const [result] = await Promise.all([
      callTool(0, 'space_wait_for_control', { spaceId, timeoutMs: 10_000 }),
      (async () => {
        toolResult(await callTool(0, 'spaces_list'));
        await person.closeTab(tabId);
      })(),
    ]);
    assert.match(expectToolError(result, 'SPACE_CLOSED'), /\b(person|human|user|you)\b/i);
    const { spaces } = toolResult<{ spaces: { spaceId: number }[] }>(await callTool(0, 'spaces_list'));
    assert.ok(spaces.every((space) => space.spaceId !== spaceId));
    assert.deepEqual((await person.tabsInWindow(windowId)).map((tab) => tab.id), [personTabId]);
  });
});
