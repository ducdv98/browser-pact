import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { expectToolError } from './g1-tools.ts';
import { content, imageBlock, imagePixels, openPage, pngSize, screenshotMeta } from './g2-tools.ts';
import { withHarness } from './harness.ts';
import { dockOn } from './person.ts';

test('screenshot settles through an in-flight request and a later DOM update', async () => {
  await withHarness({}, async (harness) => {
    const { page, reply } = await openPage(harness, 'Screenshot after settle', `${harness.urls.main}/waits.html`);
    await page.evaluate('void update()');
    assert.equal(await page.evaluate('window.working'), true);
    const replyImage = await reply('screenshot', { format: 'png' });
    const capturedBy = Date.now();
    const { bytes, mimeType } = imageBlock(replyImage);
    assert.equal(mimeType, 'image/png');
    assert.deepEqual(await imagePixels(harness, bytes, mimeType, [[20, 20]]), [[13, 171, 97, 255]]);
    const size = pngSize(bytes);
    const meta = screenshotMeta(replyImage);
    assert.deepEqual(size, await page.evaluate('({width: innerWidth, height: innerHeight})'));
    assert.equal(meta.bytes, bytes.length);
    assert.equal(meta.fullPage, false);
    assert.equal(await page.evaluate('document.querySelector("#ready").hidden'), false);
    assert.ok(capturedBy - Math.floor(await page.evaluate<number>('lastChange')) >= 120,
      'Capture should wait for DOM quiet after the final update');
    // A page that has been quiet for long is captured at once, but not after a tool that can change it.
    await reply('evaluate', { expression: `void setTimeout(() => { document.querySelector('#tile').style.background = 'rgb(200, 10, 220)'; }, 60)` });
    const changed = imageBlock(await reply('screenshot', { format: 'png' }));
    assert.deepEqual(await imagePixels(harness, changed.bytes, changed.mimeType, [[20, 20]]), [[200, 10, 220, 255]]);
  });
});

test('capture excludes the Dock for one image, supports clips and full pages, and honors file options', async () => {
  await withHarness({}, async (harness) => {
    const { page, call, reply } = await openPage(harness, 'Screenshot modes', `${harness.urls.main}/waits.html`);
    const dock = dockOn(page);
    const point = await dock.center(await dock.button('Take over'));
    const x = Math.floor(point.x);
    const y = Math.floor(point.y);
    const samples: [number, number][] = [[x, y], [x - 7, y], [x + 7, y], [x, y - 4], [x, y + 4]];
    const clean = imageBlock(await reply('screenshot', { format: 'png' }));
    const visible = imageBlock(await reply('screenshot', { format: 'png', includeOverlay: true }));
    const cleanPixels = await imagePixels(harness, clean.bytes, clean.mimeType, samples);
    assert.notDeepEqual(await imagePixels(harness, visible.bytes, visible.mimeType, samples), cleanPixels);
    await dock.button('Take over');

    const clip = await reply('screenshot', { format: 'png', target: '#tile' });
    assert.deepEqual(pngSize(imageBlock(clip).bytes), { width: 180, height: 100 });
    const entire = await reply('screenshot', { format: 'png', fullPage: true });
    assert.equal(pngSize(imageBlock(entire).bytes).height, 1600);
    assert.equal(screenshotMeta(entire).fullPage, true);

    const path = join(harness.directory, 'capture.jpeg');
    const saved = await reply('screenshot', { format: 'jpeg', quality: 85, path });
    assert.ok(content(saved).every(({ type }) => type !== 'image'));
    assert.equal(screenshotMeta(saved).savedTo, path);
    const first = await readFile(path);
    assert.equal(first.subarray(0, 3).toString('hex'), 'ffd8ff');
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    expectToolError(await call('screenshot', { format: 'jpeg', path }), 'BAD_REQUEST');
    assert.deepEqual(await readFile(path), first);

    const inline = imageBlock(await reply('screenshot', { format: 'jpeg', path, quality: 35, inline: true, overwrite: true }));
    assert.deepEqual(await readFile(path), inline.bytes);
    assert.notDeepEqual(inline.bytes, first);
    const webp = imageBlock(await reply('screenshot', { format: 'webp', quality: 80 }));
    assert.equal(webp.mimeType, 'image/webp');
    assert.equal(webp.bytes.toString('ascii', 8, 12), 'WEBP');
  });
});
