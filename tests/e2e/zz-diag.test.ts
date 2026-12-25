// Closed-shadow hooks: dock and recording-mark (REC). The rest is judged by the pixels of the stored frames.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { waitFor } from './g1-tools.ts';
import { openG4Page, overlayVisible, stateFolder, timeline } from './g4-tools.ts';
import type { G4Page } from './g4-tools.ts';
import type { Harness } from './g3-tools.ts';
import { withHarness } from './harness.ts';

test('the Dock stays away while the mouse rests on a page that changes under it, and comes when the mouse moves', { timeout: 60_000 }, async () => {
  await withHarness({}, async (harness) => {
    const tab = await openG4Page(harness, 'Resting mouse', `${harness.urls.main}/input.html`);
    const { page } = tab;
    const mouse = { x: 350, y: 250 };
    const move = (x: number) => page.command('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: mouse.y });
    const staysAway = async (context: string) => {
      for (const end = performance.now() + 600; performance.now() < end; await delay(50)) {
        assert.equal(await overlayVisible(page, 'dock'), false, `The Dock should stay hidden: ${context}`);
      }
    };
    await page.evaluate(`{ window.places = [[innerWidth, innerHeight, screenX, screenY]]; addEventListener('resize', () => places.push([innerWidth, innerHeight, screenX, screenY]));
      for (const type of ['pointermove']) addEventListener(type, (e) => places.push([type, e.clientX, e.clientY, e.screenX, e.screenY]), true); }`);
    await move(mouse.x);
    await tab.record.start();
    await staysAway('after the start');
    for (let index = 0; index < 3; index++) {
      await page.evaluate(`(() => {
        const box = document.createElement('div');
        box.style.cssText = 'position:fixed;left:300px;top:200px;width:100px;height:100px;background:rgb(${index * 60}, 90, 90)';
        document.body.append(box);
      })()`);
      await staysAway('a box came under the mouse');
      await tab.action('click', { target: '#agent' });
      await staysAway('the Agent clicked elsewhere');
    }
    await move(mouse.x);
    console.log('PLACES', JSON.stringify(await page.evaluate('[...places, [innerWidth, innerHeight, screenX, screenY]]')));
    await staysAway('the mouse reported the same place again');
    await move(mouse.x + 5);
    await waitFor(() => overlayVisible(page, 'dock'), Boolean, 'A real movement shows the Dock');
    assert.equal(await overlayVisible(page, 'recording-mark'), true);
    await tab.record.stop();
  });
});
