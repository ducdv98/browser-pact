import assert from 'node:assert/strict';
import { copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { withHarness } from './harness.ts';
import { createSpace, expectToolError, toolResult, waitFor } from './g1-tools.ts';

async function localFile(directory: string) {
  const path = join(directory, 'local-file.html');
  await copyFile(new URL('../../test-site/local-file.html', import.meta.url), path);
  return pathToFileURL(path).href;
}

test('every navigation tool refuses local URL schemes', async () => {
  await withHarness({}, async (harness) => {
    const { callTool, directory, urls } = harness;
    const fileUrl = await localFile(directory);
    const webUrl = `${urls.files}/local-file.html`;
    const { spaceId, tabId } = await createSpace(harness, 0, 'Local URL refusals', webUrl);

    for (const url of [
      fileUrl,
      `view-source:${fileUrl}`,
      'filesystem:file:///temporary/sample.html',
      'blob:file:///sample',
      'externalfile:fixtures/local-file.html',
    ]) {
      const operations = [
        ['spaces_create', { name: 'Local file Space', url }],
        ['browser_tabs', { action: 'new', spaceId, url }],
        ['browser_navigate', { tabId, url }],
        ['browser_cdp', { tabId, method: 'Page.navigate', params: { url } }],
      ] as const;
      for (const [tool, args] of operations) {
        assert.match(expectToolError(await callTool(0, tool, args), 'BAD_REQUEST'), /serve a local folder over http instead/i);
      }
    }
    for (const name of ['  file:///tmp/sample.html  ', 'view-source:file:///tmp/sample.html', 'externalfile:fixture']) {
      assert.match(expectToolError(await callTool(0, 'spaces_create', { name }), 'BAD_REQUEST'), /serve a local folder over http instead/i);
      assert.match(expectToolError(await callTool(0, 'spaces_rename', { spaceId, name }), 'BAD_REQUEST'), /serve a local folder over http instead/i);
    }
    const { frameTree } = toolResult<{ frameTree: { frame: { url: string } } }>(await callTool(0, 'browser_cdp', {
      tabId, method: 'Page.getFrameTree',
    }));
    assert.equal(frameTree.frame.url, webUrl);
  });
});

test('an intercepted local navigation leaves a managed tab blank', async () => {
  await withHarness({}, async (harness) => {
    const { callTool, directory, person, urls } = harness;
    const fileUrl = await localFile(directory);
    const { tabId, windowId } = await createSpace(harness, 0, 'Guarded document', urls.main);
    const getFrameTree = () => callTool(0, 'browser_cdp', { tabId, method: 'Page.getFrameTree' });
    toolResult(await getFrameTree());

    await person.navigateTab(tabId, fileUrl);
    await waitFor(() => person.tabsInWindow(windowId), (tabs) => (
      tabs.some((tab) => tab.id === tabId && tab.url === 'about:blank' && tab.status === 'complete')
    ), 'The guard did not replace the local navigation with a blank page');
    expectToolError(await getFrameTree(), 'LOCAL_FILE');
    toolResult(await getFrameTree());
  });
});

test('an adopted tab showing a local file refuses Agent commands and hides the title', async () => {
  await withHarness({}, async (harness) => {
    const { callTool, directory, person, urls } = harness;
    const fileUrl = await localFile(directory);
    const webUrl = `${urls.files}/local-file.html`;
    const { spaceId, windowId } = await createSpace(harness, 0, 'Local document', webUrl);
    const tabId = await person.openTab(windowId, webUrl);
    await waitFor(() => person.tabsInWindow(windowId), (tabs) => (
      tabs.some((tab) => tab.id === tabId && tab.url === webUrl && tab.status === 'complete')
    ), 'The Person-opened tab did not load over HTTP');
    toolResult(await callTool(0, 'browser_tabs', { action: 'adopt', tabId }));
    toolResult(await callTool(0, 'browser_cdp', { tabId, method: 'Page.getFrameTree' }));
    toolResult(await callTool(0, 'space_handoff', { spaceId, reason: 'Open the local fixture' }));
    await person.navigateTab(tabId, fileUrl);
    const tabs = await waitFor(() => person.tabsInWindow(windowId), (tabs) => (
      tabs.some((tab) => tab.id === tabId && tab.url === fileUrl && tab.status === 'complete')
    ), 'The Person-opened tab did not load the local file');
    assert.equal(tabs.find((tab) => tab.id === tabId)?.title, 'Local-only fixture title');

    expectToolError(await callTool(0, 'browser_cdp', { tabId, method: 'Page.getFrameTree' }), 'LOCAL_FILE');
    const { spaces } = toolResult<{ spaces: { spaceId: number; tabs: { tabId: number; title?: string }[] }[] }>(
      await callTool(0, 'spaces_list'),
    );
    const tab = spaces.find((space) => space.spaceId === spaceId)?.tabs.find((tab) => tab.tabId === tabId);
    assert.ok(tab, 'The local tab should still be listed in its Space');
    assert.equal(tab.title, undefined);
  });
});
