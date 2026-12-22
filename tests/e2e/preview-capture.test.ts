import assert from 'node:assert/strict';
import { test } from 'node:test';
import { brokerResult, center, imagePixels, openBrokerPage } from './g2-tools.ts';
import { withHarness } from './harness.ts';
import { dockOn } from './person.ts';

test('the Space preview is a small image of the live active tab and leaves the Shield in place', async () => {
  await withHarness({}, async (harness) => {
    const { broker, page, tabId } = await openBrokerPage(harness, 'Live Space preview', `${harness.urls.main}/waits.html`);
    const capture = async () => {
      const { data, mimeType } = brokerResult<{ data: string; mimeType: string }>(
        await broker.request('screenshot', { tabId, preview: true }),
      );
      assert.match(mimeType, /^image\/(?:png|jpeg|webp)$/);
      const bytes = Buffer.from(data, 'base64');
      const uri = JSON.stringify(`data:${mimeType};base64,${data}`);
      const { width, height } = await page.evaluate<{ width: number; height: number }>(`(async () => {
        const image = new Image();
        image.src = ${uri};
        await image.decode();
        return { width: image.naturalWidth, height: image.naturalHeight };
      })()`);
      const viewport = await page.evaluate<{ width: number; height: number }>('({ width: innerWidth, height: innerHeight })');
      assert.ok(width > 0 && width < viewport.width && height > 0 && height < viewport.height,
        `Preview should be smaller than the viewport, received ${width} × ${height}`);
      return (await imagePixels(harness, bytes, mimeType, [[15, 15]]))[0];
    };

    const before = await capture();
    assert.ok(before[0] > before[1] + 100 && before[0] > before[2] + 100, 'Preview should show the red page tile');
    await page.evaluate('document.querySelector("#tile").style.background = "rgb(13, 171, 97)"');
    await page.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    const after = await capture();
    assert.ok(after[1] > after[0] + 120 && after[1] > after[2] + 40, 'The next preview should show the current green tile');

    const start = await center(page, '#start');
    await page.click(start);
    assert.equal(await page.evaluate('window.working'), undefined);
    await dockOn(page).click('Take over');
    await page.click(start);
    assert.equal(await page.evaluate('window.working'), true);
  });
});
