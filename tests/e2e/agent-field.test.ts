// Closed-shadow hooks: agent-edge (data-tone=red|amber|off), agent-cursor (position at its bounding box),
// agent-label, agent-field (data-renderer=2d|webgl, data-motion=ambient|still|active|paused|static|cleared,
// data-ripple-count tracks accepted presses), dock. Hidden layers may be removed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { toolResult, waitFor } from './g1-tools.ts';
import { center, openPage } from './g2-tools.ts';
import { focusWindow, inspectOverlay, overlayHook, overlayNode } from './g3-tools.ts';
import type { PersonPage } from './g3-tools.ts';
import { withHarness } from './harness.ts';
import { dockOn } from './person.ts';
import { missingFeature } from './placeholder.ts';

async function attribute(page: PersonPage, hook: string, key: string) {
  const node = await overlayHook(page, hook);
  return node ? inspectOverlay<string | null>(page, node.nodeId,
    `function () { return this.getAttribute(${JSON.stringify(key)}); }`) : null;
}

test('the top-frame field follows the Agent, shows presses, and respects control and reduced motion', async () => {
  await withHarness({ chromeArgs: ['--disable-webgl', '--force-prefers-reduced-motion'] }, async (harness) => {
    const frameUrl = `${harness.urls.localhost}/frame.html`;
    const { page, call, windowId } = await openPage(harness, 'Agent visuals',
      `${harness.urls.main}/no-webgl.html?frame=${encodeURIComponent(frameUrl)}`);
    const dock = dockOn(page);
    await dock.button('Take over');
    assert.equal(await page.evaluate("document.createElement('canvas').getContext('webgl') === null"), true);
    if (!await overlayHook(page, 'agent-edge')) missingFeature('Agent field overlay');

    // Some machines ask for reduced motion, so Chrome starts that way here on all. The test turns it on itself later.
    await page.command('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
    });
    const motion = () => attribute(page, 'agent-field', 'data-motion');
    const tone = () => attribute(page, 'agent-edge', 'data-tone');
    const ripples = async () => Number(await attribute(page, 'agent-field', 'data-ripple-count'));
    await waitFor(tone, (value) => value === 'red', 'Driving should light the edge red');
    assert.equal(await attribute(page, 'agent-field', 'data-renderer'), '2d');
    // Brave changes some of the colours that a page reads from a canvas, never the opacity, and only that makes a dot.
    const inked = async () => {
      const node = await overlayHook(page, 'agent-field');
      return node ? inspectOverlay<boolean>(page, node.nodeId, `function () {
        const { data } = this.getContext('2d').getImageData(0, 0, this.width, this.height);
        return data.some((value, index) => index % 4 === 3 && value > 0);
      }`) : false;
    };
    const picture = async () => {
      const node = await overlayNode(page, 'agent-field');
      return inspectOverlay<string>(page, node.nodeId, 'function () { return this.toDataURL(); }');
    };
    // The window opened behind the Person's.
    await waitFor(motion, (value) => value === 'still', 'The dots should stand still in a window behind another');
    assert.equal(await inked(), true, 'The dots should show');
    const still = await picture();
    await delay(300);
    assert.equal(await picture(), still, 'Nothing should move where nobody may be looking');
    toolResult(await call('hover', { target: '#target' }));
    await waitFor(picture, (value) => value !== still, 'The trail of the cursor should show there too');
    await waitFor(motion, (value) => value === 'still', 'The dots should come to rest after a move');
    await focusWindow(harness, windowId);
    await waitFor(motion, (value) => value === 'ambient', 'An idle Agent should have ambient waves in the window in front');
    const moving = await picture();
    await waitFor(picture, (value) => value !== moving, 'The waves should move');

    const child = await harness.person.connectFrame(frameUrl);
    assert.equal(await overlayHook(child, 'agent-field'), undefined);
    assert.equal(await overlayHook(child, 'agent-cursor'), undefined);
    const target = await center(page, '#target');
    const nearTarget = async () => {
      const node = await overlayNode(page, 'agent-cursor');
      return inspectOverlay<number>(page, node.nodeId, `function () {
        const { x, y } = this.getBoundingClientRect();
        return Math.hypot(x - ${target.x}, y - ${target.y});
      }`);
    };
    const before = await ripples();
    toolResult(await call('click', { target: '#target' }));
    await waitFor(nearTarget, (distance) => distance < 12, 'The cursor should settle near the relayed position');
    assert.equal(await page.evaluate("document.querySelector('#count').value"), '1');
    assert.equal(await ripples(), before + 1);
    const label = async () => {
      const node = await overlayHook(page, 'agent-label');
      return node ? inspectOverlay<string | null>(page, node.nodeId, `function () {
        return this.checkVisibility({ opacityProperty: true }) ? this.textContent.trim() : null;
      }`) : null;
    };
    assert.equal(await label(), 'Clicking');
    await waitFor(label, (value) => value === null, 'The action label should fade');

    await page.command('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
    });
    await waitFor(motion, (value) => value === 'static', 'Reduced motion should take effect in the open page');
    const staticRipples = await ripples();
    toolResult(await call('click', { target: '#target' }));
    assert.equal(await ripples(), staticRipples);
    await page.command('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
    });
    await waitFor(motion, (value) => value === 'ambient' || value === 'active', 'The renderer should wake again');

    await dock.click('Pause');
    await waitFor(tone, (value) => value === 'amber', 'Pausing should turn the edge amber');
    await waitFor(motion, (value) => value === 'paused', 'Pausing should freeze the field');
    await dock.click('Resume');
    await dock.click('Take over');
    await waitFor(tone, (value) => value === 'off' || value === null, 'Person control should remove the edge');
    await waitFor(motion, (value) => value === 'cleared' || value === null, 'Person control should clear the field');
    assert.equal(await inked(), false, 'A cleared field should show no dots');
  });
});

test('without WebGL the field draws round dots with little work per frame', async () => {
  const { outputFiles: [bundle] } = await build({
    entryPoints: [fileURLToPath(new URL('../../extension/src/agent-field-renderer.ts', import.meta.url))],
    bundle: true, write: false, format: 'iife', globalName: 'fieldRenderer', target: 'chrome125',
  });
  await withHarness({}, async (harness) => {
    const page = await harness.person.open(`${harness.urls.main}/ambiguous.html`);
    await page.evaluate(`${bundle.text}; globalThis.fieldRenderer = fieldRenderer; undefined`);

    // Count the work instead of the time, so that the speed of the machine does not matter.
    const work = await page.evaluate<{ kind: string; objects: number; calls: number }>(`(() => {
      let objects = 0;
      let calls = 0;
      for (const name of ['Path2D', 'ImageData', 'OffscreenCanvas', 'Uint8ClampedArray', 'Int32Array', 'Uint32Array']) {
        window[name] = new Proxy(window[name], {
          construct(target, args) { objects++; return Reflect.construct(target, args); },
        });
      }
      for (const { prototype } of [CanvasRenderingContext2D, Path2D]) {
        for (const [name, { value }] of Object.entries(Object.getOwnPropertyDescriptors(prototype))) {
          if (typeof value !== 'function' || name === 'constructor') continue;
          prototype[name] = function (...args) {
            calls++;
            const result = value.apply(this, args);
            if (typeof result === 'object' && result !== null) objects++;
            return result;
          };
        }
      }
      const renderer = fieldRenderer.createCanvasRenderer(document.createElement('canvas'));
      renderer.resize(1280, 900, 1);
      const dots = new Float32Array(4 * 160 * 113);
      for (let index = 0; index < dots.length / 4; index++) {
        dots.set([8 * (index % 160) + 4, 8 * Math.floor(index / 160) + 4, 0.9, (index % 100) / 100], 4 * index);
      }
      renderer.draw(dots, [255, 255, 255]);
      objects = calls = 0;
      const frames = 10;
      for (let frame = 0; frame < frames; frame++) renderer.draw(dots, [255, 255, 255]);
      return { kind: renderer.kind, objects: objects / frames, calls: calls / frames };
    })()`);
    assert.equal(work.kind, '2d');
    assert.equal(work.objects, 0, 'A frame should not leave drawing objects for Chrome to free');
    assert.ok(work.calls <= 20, `A frame made ${work.calls} canvas calls for 18080 dots`);

    for (const scale of [1, 1.5, 2]) {
      // Each dot has its own radius, opacity and place between the pixels. Some touch or cross the edge.
      const difference = await page.evaluate<{ largest: number; mean: number; colour: number; left: number }>(`(() => {
        const width = 160, height = 100, scale = ${scale}, finer = 8, color = [255, 180, 71];
        const dots = [];
        for (let index = 0; index < 260; index++) {
          dots.push(8 * (index % 20) + 4 + 7 * Math.sin(index), 8 * Math.floor(index / 20) + 4 + 7 * Math.cos(3 * index),
            0.55 + (index * 7 % 100) / 40, (index * 13 % 101) / 100);
        }
        const read = (canvas) => canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
        const drawn = document.createElement('canvas');
        const renderer = fieldRenderer.createCanvasRenderer(drawn);
        renderer.resize(width, height, scale);
        renderer.draw(new Float32Array(dots), [0, 0, 0]);
        renderer.draw(new Float32Array(dots), color);

        // Chrome's own edges of such small circles are rough, so draw them larger and take the average.
        const expected = document.createElement('canvas');
        expected.width = width * scale * finer;
        expected.height = height * scale * finer;
        const context = expected.getContext('2d');
        context.scale(scale * finer, scale * finer);
        context.fillStyle = 'rgb(255 180 71)';
        for (let index = 0; index < dots.length; index += 4) {
          // The field shows opacity in 12 steps.
          context.globalAlpha = (Math.min(11, Math.floor(dots[index + 3] * 12)) + 0.5) / 12;
          context.beginPath();
          context.arc(dots[index], dots[index + 1], dots[index + 2], 0, 2 * Math.PI);
          context.fill();
        }
        const pixels = read(drawn), circles = read(expected);
        const average = (column, row) => {
          let sum = 0;
          for (let y = row * finer; y < (row + 1) * finer; y++) {
            for (let x = column * finer; x < (column + 1) * finer; x++) sum += circles[4 * (y * expected.width + x) + 3];
          }
          return sum / finer ** 2;
        };
        let largest = 0, total = 0, inked = 0, colour = 0;
        for (let row = 0; row < drawn.height; row++) {
          for (let column = 0; column < drawn.width; column++) {
            const [red, green, blue, alpha] = pixels.subarray(4 * (row * drawn.width + column));
            const wanted = average(column, row);
            largest = Math.max(largest, Math.abs(alpha - wanted));
            total += Math.abs(alpha - wanted);
            if (wanted) inked++;
            // Chrome rounds the colour of faint pixels.
            if (alpha > 128) {
              for (const [channel, value] of [red, green, blue].entries()) {
                colour = Math.max(colour, Math.abs(value - color[channel]));
              }
            }
          }
        }
        renderer.clear();
        return { largest, mean: total / inked, colour, left: read(drawn).filter((value, index) => index % 4 === 3 && value > 0).length };
      })()`);
      assert.ok(difference.largest <= 40 && difference.mean <= 4 && difference.colour <= 2,
        `Dots at scale ${scale} should look like circles: ${JSON.stringify(difference)}`);
      assert.equal(difference.left, 0, 'Clearing should leave nothing');
    }
  });
});

test('the Dock remains above modal and fullscreen content', async () => {
  await withHarness({}, async (harness) => {
    const { page, windowId } = await openPage(harness, 'Top layer', `${harness.urls.main}/modal-fullscreen.html`);
    // The Person can only click into fullscreen on a window in front.
    await focusWindow(harness, windowId);
    const dock = dockOn(page);
    await dock.button('Take over');
    if (!await overlayHook(page, 'agent-edge')) missingFeature('Agent field overlay');
    for (const [opener, shown] of [
      ['#open-dialog', "document.querySelector('dialog').matches(':modal')"],
      ['#enter-fullscreen', "document.fullscreenElement?.id === 'fullscreen'"],
    ]) {
      await dock.click('Take over');
      await page.click(await center(page, opener));
      await waitFor(() => page.evaluate(shown), Boolean, `${opener} should open`);
      await dock.click('Give back');
      await dock.button('Take over');
      await page.evaluate(`document.querySelector('dialog').close();
        document.fullscreenElement && document.exitFullscreen();`);
    }
  });
});
