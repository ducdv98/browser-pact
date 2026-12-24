import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { expectToolError, waitFor } from './g1-tools.ts';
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

test('screenshot waits for what the page cannot be asked about and for running animations, but not for endless ones', async () => {
  await withHarness({}, async (harness) => {
    const { page, reply, action } = await openPage(harness, 'Half-changed pages', `${harness.urls.main}/results.html`);
    const pixel = async (x: number, y: number) => {
      const { bytes, mimeType } = imageBlock(await reply('screenshot', { format: 'png' }));
      return (await imagePixels(harness, bytes, mimeType, [[x, y]]))[0];
    };
    const black = [0, 0, 0, 255];

    /**
     * Starts a change in the page and takes a picture, until the page changed after the picture was asked for and before
     * `limitMs`, the longest that a picture surely waits for such a change: a busy machine can be too late with either, and then the picture shows nothing about the wait.
     */
    const whileChanging = async (start: string, limitMs: number, x: number, y: number) => {
      for (let attempt = 1; ; attempt += 1) {
        await page.evaluate('void (window.changedAt = null)');
        await delay(300);
        await page.evaluate(start);
        const askedAt = Date.now();
        const seen = await pixel(x, y);
        const changedAt = (await waitFor(() => page.evaluate<number | null>('changedAt'), (value) => value !== null, 'The page should change'))!;
        if (changedAt > askedAt && changedAt < askedAt + limitMs) return seen;
        assert.ok(attempt < 10, `The page never changed in time; last: ${changedAt - askedAt} ms after the picture was asked for`);
      }
    };

    // Nobody outside sees when content of a frame or a shadow root changes.
    for (const kind of ['frame', 'shadow root']) {
      for (const ms of [60, 100]) {
        await page.evaluate(`new Promise((resolve) => {
          document.querySelector('#inner')?.remove();
          const inner = document.createElement(${JSON.stringify(kind === 'frame' ? 'iframe' : 'div')});
          inner.id = 'inner';
          inner.style = 'position:fixed;left:0;top:100px;width:200px;height:200px;border:0;z-index:99';
          const ready = (root) => {
            root.innerHTML = '<div id="box" style="position:fixed;left:0;top:0;width:200px;height:200px;background:#fff">Empty</div>';
            window.startInner = () => {
              const box = root.querySelector('#box');
              box.textContent = 'Loaded rows';
              box.style.background = '#fff';
              setTimeout(() => { box.style.background = '#000'; window.changedAt = Date.now(); }, ${ms});
            };
            resolve();
          };
          if (inner.localName === 'iframe') {
            inner.srcdoc = '<body>';
            inner.onload = () => ready(inner.contentDocument.body);
            document.body.append(inner);
          } else {
            inner.style.transform = 'translate(0)';
            document.body.append(inner);
            ready(inner.attachShadow({ mode: 'open' }));
          }
        })`);
        assert.deepEqual(await whileChanging('startInner()', ms + 15, 150, 250), black, `${kind}, ${ms} ms`);
      }
    }
    await page.evaluate("document.querySelector('#inner').remove()");

    await page.evaluate(`void (() => {
      document.body.insertAdjacentHTML('beforeend', '<div id="fade" style="position:fixed;left:0;top:100px;width:200px;height:200px;background:#fff;z-index:99;pointer-events:none;transition:background 300ms linear"></div>');
      document.querySelector('#noop').onclick = () => { document.querySelector('#fade').style.background = '#000'; };
    })()`);
    await action('click', { target: '#noop' });
    assert.deepEqual(await pixel(150, 250), black, 'A fade of 300 ms');
    // Without the click, the picture is sure to be asked for during the fade.
    await page.evaluate(`void (() => {
      const fade = document.querySelector('#fade');
      fade.ontransitionend = () => { window.changedAt = Date.now(); };
      window.fadeAgain = () => {
        fade.style.transition = 'none';
        fade.style.background = '#fff';
        fade.getBoundingClientRect();
        fade.style.transition = 'background 400ms linear';
        fade.style.background = '#000';
      };
    })()`);
    // It begins and ends with a drawn frame, and a machine without a GPU draws few. A picture waits for one that ends within 500 ms.
    assert.deepEqual(await whileChanging('fadeAgain()', 500, 150, 250), black, 'A fade that has just begun');

    // Neither an endless animation nor a very long one is worth a wait. The same page without them says how fast this machine is.
    const quickest = async () => {
      await delay(300);
      const times: number[] = [];
      for (let index = 0; index < 5; index += 1) {
        const start = performance.now();
        await reply('screenshot', { format: 'png' });
        times.push(performance.now() - start);
      }
      return Math.min(...times);
    };
    const still = await quickest();
    await page.evaluate(`void (() => {
      const fade = document.querySelector('#fade');
      fade.animate([{ opacity: 1 }, { opacity: 0.5 }], { duration: 300, iterations: Infinity });
      fade.animate([{ left: 0 }, { left: '50px' }], 60_000);
    })()`);
    const moving = await quickest();
    assert.ok(moving < still + 300, `A screenshot took ${Math.round(moving)} ms with animations and ${Math.round(still)} ms without`);
  });
});

test('a full-page image has the whole document, with what lies outside the body', async () => {
  await withHarness({}, async (harness) => {
    const { page, reply } = await openPage(harness, 'Whole document', `${harness.urls.main}/waits.html`);
    await page.evaluate(`void (() => {
      document.body.style.margin = '40px 0';
      const corner = document.createElement('div');
      corner.style.cssText = 'position:absolute;left:1900px;top:2000px;width:100px;height:100px;background:rgb(1, 200, 3)';
      document.documentElement.append(corner);
    })()`);
    const answer = await reply('screenshot', { format: 'png', fullPage: true });
    const { bytes, mimeType } = imageBlock(answer);
    assert.deepEqual(pngSize(bytes), { width: 2000, height: 2100 });
    assert.deepEqual(screenshotMeta(answer).contentSize, { width: 2000, height: 2100 });
    assert.deepEqual(await imagePixels(harness, bytes, mimeType, [[1990, 2090]]), [[1, 200, 3, 255]]);

    await page.evaluate('void document.documentElement.lastElementChild.remove()');
    assert.equal(pngSize(imageBlock(await reply('screenshot', { format: 'png', fullPage: true })).bytes).height, 1680);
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
