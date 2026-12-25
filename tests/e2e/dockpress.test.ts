import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { expectToolError, waitFor } from './g1-tools.ts';
import { brokerError, brokerResult, center, openBrokerPage, openPage } from './g2-tools.ts';
import { extensionWorker, focusWindow } from './g3-tools.ts';
import { withHarness } from './harness.ts';
import { dockOn } from './person.ts';

function aroundStep(worker: Awaited<ReturnType<typeof extensionWorker>>, tabId: number, type: string, code: { before?: string; after?: string }) {
  return worker.evaluate(`{
    globalThis.realSend ??= chrome.debugger.sendCommand.bind(chrome.debugger);
    let done = false;
    chrome.debugger.sendCommand = async (target, method, params) => {
      if (done || target.tabId !== ${tabId} || params?.type !== ${JSON.stringify(type)}) return realSend(target, method, params);
      done = true;
      ${code.before ?? ''}
      const result = await realSend(target, method, params);
      ${code.after ?? ''}
      return result;
    };
  }`);
}

for (const slow of (process.env.SLOW ?? Array(12).fill(0).join()).split(',').map(Number)) test(`slow ${slow}`, async () => {
  await withHarness({}, async (harness) => {
    const { page, batch, tabId } = await openBrokerPage(harness, 'Moving Dock', `${harness.urls.main}/input.html`);
    const worker = await extensionWorker(harness);
    // Chrome lays out a page behind another window late or never, and this test counts the changes of its size.
    await focusWindow(harness, await worker.evaluate<number>(`chrome.tabs.get(${tabId}).then(({ windowId }) => windowId)`));
    const dock = dockOn(page);
    await dock.button('Take over');
    await page.evaluate(`new Promise((resolve) => {
      document.body.innerHTML = '<iframe style="position: fixed; inset: 0; width: 100%; height: 100%; border: 0"></iframe>';
      const frame = document.querySelector('iframe');
      frame.onload = resolve;
      frame.src = '/input-next.html';
    })`);
    const size = await page.evaluate<{ width: number; height: number }>('({ width: innerWidth, height: innerHeight - 150 })');
    const small = { ...size, deviceScaleFactor: 0, mobile: false };
    // Where the button is once the window has become smaller.
    await page.command('Emulation.setDeviceMetricsOverride', small);
    await waitFor(() => page.evaluate('innerHeight'), (height) => height === size.height, 'The page should become smaller');
    await delay(200);
    const at = await dock.center(await dock.button('Take over'));
    await page.command('Emulation.clearDeviceMetricsOverride');
    await waitFor(() => page.evaluate('innerHeight'), (height) => height !== size.height, 'The page should be as before');
    await delay(200);
    await page.evaluate("window.onDock = 0, addEventListener('resize', () => { onDock++; })");
    await aroundStep(worker, tabId, 'mousePressed', {
      before: `await new Promise((r) => setTimeout(r, ${slow / 2})); await realSend(target, 'Emulation.setDeviceMetricsOverride', ${JSON.stringify(small)});
        await realSend(target, 'Runtime.evaluate', { awaitPromise: true, expression: 'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))' }); await new Promise((r) => setTimeout(r, ${slow / 2}));`,
    });
    await page.evaluate(`window.got = []; for (const [name, view] of [['page', window], ['frame', document.querySelector('iframe').contentWindow]]) {
      for (const type of ['mousedown', 'mouseup', 'click']) view.addEventListener(type, (event) => got.push(name + ' ' + type + ' ' + event.target.localName + ' ' + event.clientX + ',' + event.clientY + ' ' + Math.round(performance.now())), true);
    }`);
    const mouse = (type: string, buttons: number, button = 'left') => (
      { method: 'Input.dispatchMouseEvent' as const, params: { type, ...at, button, buttons, clickCount: 1 } });
    const reply = await batch([mouse('mouseMoved', 0, 'none'), mouse('mousePressed', 1), mouse('mouseReleased', 0)], 8_000, 20_000);
    console.log(slow, JSON.stringify([at, size]), JSON.stringify(reply), JSON.stringify(await page.evaluate('[got, onDock, innerWidth, innerHeight, JSON.stringify(document.querySelector("iframe")?.getBoundingClientRect()), devicePixelRatio, scrollY, visualViewport.scale]')));
    assert.equal(await page.evaluate('onDock'), 1, 'The Dock should have moved during the action');
    // No document got the click, and the Agent must not hear that it worked.
    assert.deepEqual(await page.evaluate('got'), []);
    assert.match(brokerError(reply, 'INPUT_INTERRUPTED').message, /did not arrive where it was aimed.*check the page/i);
    await dock.button('Take over');
    // The same place is the Person's again.
    await page.click(at);
    await dock.button('Give back');
  });
});
