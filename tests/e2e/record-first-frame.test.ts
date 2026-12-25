// Closed-shadow hooks: dock and recording-mark (REC). The rest is judged by the pixels of the stored frames.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { waitFor } from './g1-tools.ts';
import { openG4Page, overlayVisible, stateFolder, timeline } from './g4-tools.ts';
import type { G4Page } from './g4-tools.ts';
import { focusWindow } from './g3-tools.ts';
import type { Harness } from './g3-tools.ts';
import { withHarness } from './harness.ts';

const starts = 6;

/** Leaves nothing but one colour, so that every other pixel in a frame is the overlay's. */
const paint = (tab: G4Page, color: string) =>
  tab.page.evaluate(`document.body.replaceChildren(); document.documentElement.style.background = '${color}'`);

/** The green of the middle of each stored frame, and how far the pixels are apart where the overlay draws. */
async function readFrames(harness: Harness, recording: string) {
  const { frames } = await timeline(harness, recording);
  const seen = [];
  for (const { file, ms } of frames) {
    const jpeg = await readFile(join(stateFolder(harness), 'recordings', recording, file), 'base64');
    seen.push({ ms, ...await harness.person.extension.evaluate<{ page: number; edge: number; dots: number; dock: number }>(`(async () => {
      const image = await createImageBitmap(await (await fetch('data:image/jpeg;base64,${jpeg}')).blob());
      const { width, height } = image;
      const context = new OffscreenCanvas(width, height).getContext('2d');
      context.drawImage(image, 0, 0);
      const spread = (x, y, w, h) => {
        const greens = context.getImageData(x, y, w, h).data.filter((_, index) => index % 4 === 1);
        return Math.max(...greens) - Math.min(...greens);
      };
      return {
        page: context.getImageData(width / 2, height / 2, 1, 1).data[1],
        edge: spread(0, height / 2, 12, 100), dots: spread(100, 100, 100, 100), dock: spread(width - 160, height - 60, 140, 40),
      };
    })()`) });
  }
  return seen;
}

function assertPageOnly(frames: Awaited<ReturnType<typeof readFrames>>, context: string) {
  const covered = frames.filter(({ edge, dots, dock }) => Math.max(edge, dots, dock) > 3);
  assert.deepEqual(covered, [], `${context}: no frame may show the overlay`);
  assert.equal(frames[0].ms, 0, `${context}: the recording begins with its first frame`);
}

test('every recording of a static page begins with the page and without the overlay', { timeout: 90_000 }, async () => {
  await withHarness({}, async (harness) => {
    const tab = await openG4Page(harness, 'Static page', `${harness.urls.main}/input.html`);
    for (let index = 1; index <= starts; index++) {
      await paint(tab, 'rgb(200, 200, 200)');
      await waitFor(() => overlayVisible(tab.page, 'dock'), Boolean, 'The Dock shows before the recording');
      const { recording } = await tab.record.start({ live: index % 2 === 1 });
      const { frames } = await tab.record.status();
      await paint(tab, 'rgb(240, 240, 240)');
      await waitFor(() => tab.record.status(), (status) => status.frames > frames, 'Record the change after the start');
      await tab.record.stop();
      const seen = await readFrames(harness, recording);
      assertPageOnly(seen, `start ${index}`);
      assert.ok(frames > 0, 'A static page sends no other frame, so a started recording must have one');
      assert.ok(Math.abs(seen[0].page - 200) <= 3, `The first frame shows the page as it was at the start: ${seen[0].page}`);
      assert.ok(Math.abs(seen.at(-1)!.page - 240) <= 3, `The last frame shows the change: ${seen.at(-1)!.page}`);
    }
  });
});

test('every recording of a page that keeps changing begins without the overlay', { timeout: 90_000 }, async () => {
  await withHarness({}, async (harness) => {
    const tab = await openG4Page(harness, 'Changing page', `${harness.urls.main}/input.html`);
    await paint(tab, 'rgb(200, 200, 200)');
    await tab.page.evaluate(`setInterval(() => {
      globalThis.light = !globalThis.light;
      document.documentElement.style.background = globalThis.light ? 'rgb(240, 240, 240)' : 'rgb(200, 200, 200)';
    }, 40)`);
    for (let index = 1; index <= starts; index++) {
      await waitFor(() => overlayVisible(tab.page, 'dock'), Boolean, 'The Dock shows before the recording');
      const { recording } = await tab.record.start({ live: index % 2 === 1 });
      await waitFor(() => tab.record.status(), ({ frames }) => frames >= 4, 'Record the changes');
      await tab.record.stop();
      assertPageOnly(await readFrames(harness, recording), `start ${index}`);
    }
  });
});

test('every recording of a tab behind another begins with the page and without the overlay', { timeout: 90_000 }, async () => {
  await withHarness({}, async (harness) => {
    const tab = await openG4Page(harness, 'Tab behind', `${harness.urls.main}/input.html`);
    for (let index = 1; index <= starts; index++) {
      await harness.person.extension.evaluate(`chrome.tabs.update(${tab.tabId}, { active: true })`);
      await paint(tab, 'rgb(200, 200, 200)');
      await waitFor(() => overlayVisible(tab.page, 'dock'), Boolean, 'The Dock shows before the recording');
      await harness.person.openTab(tab.windowId, `${harness.urls.main}/input-next.html`);
      // Chrome stops drawing the covered tab a moment later.
      await delay(700);
      const { recording } = await tab.record.start();
      const { frames } = await tab.record.status();
      await tab.record.stop();
      const seen = await readFrames(harness, recording);
      assertPageOnly(seen, `start ${index}`);
      assert.ok(frames > 0, 'A started recording must have a frame');
      assert.ok(Math.abs(seen[0].page - 200) <= 3, `The first frame shows the page: ${seen[0].page}`);
    }
  });
});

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
    // A new window behind another gets its last size late. The page then lies elsewhere on the screen, and so does this mouse.
    await focusWindow(harness, tab.windowId);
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
    await staysAway('the mouse reported the same place again');
    await move(mouse.x + 5);
    await waitFor(() => overlayVisible(page, 'dock'), Boolean, 'A real movement shows the Dock');
    assert.equal(await overlayVisible(page, 'recording-mark'), true);
    await tab.record.stop();
  });
});
