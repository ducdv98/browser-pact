import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { withHarness } from './harness.ts';
import { createSpace, expectToolError, toolResult, waitFor } from './g1-tools.ts';
import { openPage } from './g2-tools.ts';
import { extensionWorker } from './g3-tools.ts';
import { dockOn } from './person.ts';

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

test('the Agent keeps its debugger when Chrome refuses it near the other extension’s iframe', async () => {
  await withHarness({ fixtureExtensions: [fixture] }, async (harness) => {
    const { person, urls } = harness;
    const url = `${urls.main}/foreign-extension.html`;
    // Before there is a Space, because Chrome opens a tab in the focused window and a Space removes the iframe.
    const ordinaryTab = await person.open(url);
    const source = await waitFor(() => ordinaryTab.evaluate<string | undefined>('document.querySelector("#extension-frame")?.src'),
      Boolean, 'The other extension should insert its iframe in the ordinary tab');
    const { page, tabId } = await openPage(harness, 'Refused debugger', url);
    const evaluate = async () => toolResult<{ result: { value: number } }>(await harness.callTool(0, 'browser_cdp', {
      tabId, method: 'Runtime.evaluate', params: { expression: '6 * 7', returnByValue: true },
    })).result.value;
    // Forget the attachment without telling the background, whose next command then finds it gone.
    const drop = async () => {
      await person.extension.evaluate(`chrome.debugger.detach({ tabId: ${tabId} })`);
      expectToolError(await harness.callTool(0, 'browser_cdp', { tabId, method: 'Runtime.evaluate', params: { expression: '1' } }),
        'DEBUGGER_DETACHED');
    };
    const attach = () => person.extension.evaluate<string>(
      `chrome.debugger.attach({ tabId: ${tabId} }, '1.3').then(() => 'attached', (error) => error.message)`);
    assert.equal(await evaluate(), 42);

    // Chrome refuses to detach while the iframe is there, which leaves the extension's own attachment behind.
    await drop();
    assert.equal(await attach(), 'attached');
    assert.equal(await evaluate(), 42);

    // An iframe that goes to the other extension later is not removed, so the page decides when it leaves.
    await drop();
    await page.evaluate(`(() => {
      const frame = document.body.appendChild(document.createElement('iframe'));
      frame.id = 'late-frame';
      frame.onload = () => { frame.onload = null; frame.contentWindow.location = ${JSON.stringify(source)}; };
      frame.src = '/';
    })()`);
    const probe = () => person.extension.evaluate<string>(`chrome.debugger.attach({ tabId: ${tabId} }, '1.3')
      .then(() => chrome.debugger.detach({ tabId: ${tabId} })).then(() => 'allowed', (error) => error.message)`);
    await waitFor(probe, (answer) => /different extension/.test(answer), 'Chrome should refuse the debugger');
    await page.evaluate(`void setTimeout(() => document.querySelector('#late-frame').remove(), 500)`);
    assert.equal(await evaluate(), 42);

    // Take over ends the debugger too, even if Chrome refuses the first detach.
    const worker = await extensionWorker(harness);
    await worker.evaluate(`{
      const detach = chrome.debugger.detach.bind(chrome.debugger);
      globalThis.refusals = 0;
      chrome.debugger.detach = async (target) => {
        if (target.tabId === ${tabId} && refusals++ < 3) {
          throw new Error('Cannot access a chrome-extension:// URL of different extension');
        }
        return detach(target);
      };
    }`);
    await dockOn(page).click('Take over');
    await waitFor(() => worker.evaluate<number>('refusals'), (count) => count > 0, 'Take over should detach the debugger');
    // Attaching works only when the extension's own attachment is gone.
    await waitFor(probe, (answer) => answer === 'allowed', 'Take over should try the refused detach again');
  });
});
