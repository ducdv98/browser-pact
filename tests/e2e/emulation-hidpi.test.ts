import assert from 'node:assert/strict';
import { test } from 'node:test';
import { imageBlock, openPage, pngSize, screenshotMeta } from './g2-tools.ts';
import { withHarness } from './harness.ts';

test('screenshots use CSS pixels by default, preserve device pixels on request, and preserve pinch zoom', async () => {
  await withHarness({}, async (harness) => {
    const { page, action, reply } = await openPage(harness, 'HiDPI capture', `${harness.urls.main}/waits.html`);
    await action('emulate', { width: 400, height: 300, deviceScaleFactor: 2 });
    assert.deepEqual(await page.evaluate('[innerWidth, innerHeight, devicePixelRatio]'), [400, 300, 2]);

    const plain = await reply('screenshot', { format: 'png' });
    assert.deepEqual(pngSize(imageBlock(plain).bytes), { width: 400, height: 300 });
    assert.equal(screenshotMeta(plain).scale, 1);
    const hiDpi = await reply('screenshot', { format: 'png', hiDpi: true });
    assert.deepEqual(pngSize(imageBlock(hiDpi).bytes), { width: 800, height: 600 });
    assert.equal(screenshotMeta(hiDpi).scale, 2);

    await page.command('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
    const before = await page.evaluate<number[]>('[visualViewport.width, visualViewport.height, visualViewport.scale]');
    assert.deepEqual(before, [200, 150, 2]);
    const zoomed = await reply('screenshot', { format: 'png' });
    const size = pngSize(imageBlock(zoomed).bytes);
    assert.deepEqual(size, { width: 400, height: 300 });
    assert.equal(screenshotMeta(zoomed).scale, size.width / before[0]);
    assert.deepEqual(await page.evaluate('[visualViewport.width, visualViewport.height, visualViewport.scale]'), before);
  });
});
