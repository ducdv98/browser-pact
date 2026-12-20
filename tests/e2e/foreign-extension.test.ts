import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { withHarness } from './harness.ts';
import { createSpace, toolResult, waitFor } from './g1-tools.ts';

const fixture = fileURLToPath(new URL('../fixtures/foreign-frame/', import.meta.url));

test('a Space tab drops the other extension’s iframe and keeps the web iframe', async () => {
  await withHarness({ fixtureExtensions: [fixture] }, async (harness) => {
    const { callTool, person, urls } = harness;
    const url = `${urls.main}/foreign-extension.html`;
    const ordinaryTab = await person.open(url);
    await waitFor(
      () => ordinaryTab.evaluate('document.documentElement.dataset.extensionFrameLoaded'),
      (loaded) => loaded === 'true',
      'The other extension’s iframe did not load in the ordinary tab',
    );

    const { tabId } = await createSpace(harness, 0, 'Foreign frame', url);
    const expression = `({
      injected: document.documentElement.dataset.extensionFrameInjected === 'true',
      remaining: Boolean(document.querySelector('#extension-frame')),
      webFrame: document.querySelector('#web-frame')?.getAttribute('src'),
    })`;
    const readFrames = async () => toolResult<{
      result: { value: { injected: boolean; remaining: boolean; webFrame: string } };
    }>(await callTool(0, 'browser_cdp', {
      tabId, method: 'Runtime.evaluate', params: { expression, returnByValue: true },
    })).result.value;
    const frames = await waitFor(readFrames, ({ injected, remaining }) => injected && !remaining,
      'The other extension should insert its iframe and the Space should remove it');
    assert.equal(frames.webFrame, '/');
  });
});
