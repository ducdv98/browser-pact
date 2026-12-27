import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { waitFor } from './g1-tools.ts';
import { withHarness } from './harness.ts';
import { serveSite } from './site-server.ts';
import { moveRealMouse } from './wayland-keyboard.ts';

type View = { width: number; height: number; theme: 'light' | 'dark'; reduced?: boolean };
const phone = { width: 360, height: 740 };
const desktop = { width: 1280, height: 800 };
const tab = { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 };
const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' };

test('the product site works at both widths, by keyboard, and loads only its own files', { timeout: 180_000 }, async (t) => {
  const site = await serveSite();
  try {
    await withHarness({}, async (harness) => {
      const page = await harness.person.open('about:blank');
      const requests: string[] = [];
      const problems: string[] = [];
      harness.browser.onEvent = ({ method, params }) => {
        const event = params as {
          request?: { url: string }; response?: { url: string; status: number }; entry?: { level: string; text: string };
          errorText?: string; canceled?: boolean; exceptionDetails?: { text: string };
        };
        // Chrome's video controls have data: pictures, which use no network.
        if (method === 'Network.requestWillBeSent' && !event.request!.url.startsWith('data:')) requests.push(event.request!.url);
        if (method === 'Network.responseReceived' && event.response!.status >= 400) problems.push(`${event.response!.status} ${event.response!.url}`);
        if (method === 'Network.loadingFailed' && !event.canceled) problems.push(event.errorText!);
        if (method === 'Log.entryAdded' && event.entry!.level === 'error') problems.push(event.entry!.text);
        if (method === 'Runtime.exceptionThrown') problems.push(event.exceptionDetails!.text);
      };
      for (const domain of ['Network', 'Log', 'Runtime', 'Page']) await page.command(`${domain}.enable`);

      const open = async ({ width, height, theme, reduced = false }: View) => {
        await page.command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
        await page.command('Emulation.setEmulatedMedia', { features: [
          { name: 'prefers-color-scheme', value: theme }, { name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' },
          { name: 'prefers-reduced-transparency', value: 'no-preference' }, { name: 'forced-colors', value: 'none' },
        ] });
        await page.command('Page.navigate', { url: site.url });
        await waitFor(() => page.evaluate<boolean>(`location.href === ${JSON.stringify(site.url)} && document.readyState === 'complete'`),
          Boolean, 'The site should load');
      };

      const backgrounds = new Set<string>();
      for (const view of [
        { ...phone, theme: 'light' }, { ...phone, theme: 'dark' }, { ...desktop, theme: 'light' }, { ...desktop, theme: 'dark' },
      ] satisfies View[]) {
        await open(view);
        const name = `${view.width} px, ${view.theme}`;
        const layout = await page.evaluate<{ widths: number[]; room: number; wide: string[]; images: number; background: string }>(`({
          widths: [innerWidth, document.documentElement.scrollWidth], room: document.documentElement.clientWidth,
          wide: [...document.body.querySelectorAll('*')].filter((part) => part.getBoundingClientRect().right > document.documentElement.clientWidth + 0.5)
            .map((part) => part.tagName + '.' + part.className),
          images: [...document.images].filter((image) => !image.alt && !image.closest('[aria-hidden]') || !image.naturalWidth).length,
          background: getComputedStyle(document.documentElement).backgroundColor,
        })`);
        assert.deepEqual({ widths: layout.widths, wide: layout.wide, images: layout.images }, { widths: [view.width, layout.room], wide: [], images: 0 }, name);
        backgrounds.add(layout.background);
        assert.deepEqual(await lowContrast(page), [], name);
      }
      assert.equal(backgrounds.size, 2, 'Each theme should have its own background');

      const surfaces = () => page.evaluate<{ blur: string; solid: boolean }[]>(`[...document.querySelectorAll('.top, .dock')].map((element) => {
        const { backdropFilter, backgroundColor } = getComputedStyle(element);
        return { blur: backdropFilter, solid: backgroundColor.startsWith('rgb(') };
      })`);
      assert.deepEqual(await surfaces(), Array(2).fill({ blur: 'blur(12px)', solid: false }));
      for (const preference of ['prefers-reduced-transparency', 'forced-colors']) {
        await page.command('Emulation.setEmulatedMedia', { features: [
          { name: 'prefers-color-scheme', value: 'dark' },
          { name: preference, value: preference === 'forced-colors' ? 'active' : 'reduce' },
        ] });
        assert.deepEqual(await surfaces(), Array(2).fill({ blur: 'none', solid: true }), preference);
      }

      // The Person's browser can have a text size twice the normal one.
      await open({ ...phone, theme: 'light' });
      await page.evaluate(`document.documentElement.style.fontSize = '34px'`);
      assert.deepEqual(await page.evaluate(`[innerWidth, document.documentElement.scrollWidth]`), [phone.width, phone.width], 'Large text should fit');

      // By keyboard only: every control gets the focus, in reading order, and shows it.
      await open({ ...desktop, theme: 'light', reduced: true });
      const controls = await page.evaluate<number>(`document.querySelectorAll('a[href], button').length`);
      const seen = new Set<string>();
      for (let step = 0; step < controls * 8 && seen.size < controls; step++) {
        await page.keys(tab);
        const focus = await page.evaluate<{ index: number; name: string; ring: boolean; shown: boolean }>(`(() => {
          const active = document.activeElement;
          const box = active.getBoundingClientRect();
          const style = getComputedStyle(active);
          return {
            index: [...document.querySelectorAll('a[href], button')].indexOf(active), name: active.textContent.trim(),
            ring: style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 2,
            shown: box.bottom > 0 && box.top < innerHeight,
          };
        })()`);
        if (focus.index < 0) continue;
        if (!seen.has(String(focus.index))) assert.equal(focus.index, seen.size, `${focus.name} should have the focus in reading order`);
        seen.add(String(focus.index));
        assert.ok(focus.shown && focus.ring, `${focus.name} should show that it has the focus`);
      }
      assert.equal(seen.size, controls);

      // The Dock of the page: the edge follows who has control, and the focus is not lost.
      await page.evaluate(`document.querySelector('.dock button').focus()`);
      const state = () => page.evaluate<{ edge: string; dock: string; focus: string }>(`({
        edge: getComputedStyle(document.querySelector('.edge')).boxShadow,
        dock: document.querySelector('.dock strong').textContent, focus: document.activeElement.textContent,
      })`);
      const filledAction = () => page.evaluate<boolean>(`getComputedStyle(document.activeElement).backgroundColor
        === getComputedStyle(document.querySelector('.dock')).color`);
      const driving = await state();
      assert.match(driving.edge, /232, 50, 79/);
      assert.equal(driving.focus, 'Take over');
      assert.equal(await filledAction(), true);
      await page.keys(enter);
      const yours = await state();
      assert.equal(yours.edge, 'none');
      assert.deepEqual([yours.dock, yours.focus], ['You’re in control', 'Give back']);
      assert.equal(await filledAction(), true);
      assert.deepEqual(await lowContrast(page), []);
      await page.keys(enter);
      assert.deepEqual(await state(), driving);
      await page.keys(tab, enter);
      const paused = await state();
      assert.match(paused.edge, /238, 154, 40/);
      assert.equal(paused.focus, 'Resume');
      assert.equal(await filledAction(), true);
      assert.deepEqual(await lowContrast(page), []);
      await page.keys(enter);
      assert.deepEqual(await state(), driving);
      assert.equal(await page.evaluate(`document.getAnimations().length`), 0, 'Nothing should move with reduced motion');

      const dockBrightness = async () => {
        const clip = await page.evaluate<object>(`(({ x, y, width, height }) => (
          { x: x + scrollX + width * 0.7, y: y + scrollY + height * 0.94, width: width * 0.25, height: height * 0.04, scale: 1 }
        ))(document.querySelector('video').getBoundingClientRect())`);
        const { data } = await page.command<{ data: string }>('Page.captureScreenshot', { format: 'png', clip });
        // The policy of the site allows no data: pictures, so the bytes go in directly.
        return page.evaluate<number>(`(async () => {
          const bytes = Uint8Array.from(atob('${data}'), (letter) => letter.charCodeAt(0));
          const picture = await createImageBitmap(new Blob([bytes]));
          const canvas = new OffscreenCanvas(picture.width, picture.height).getContext('2d');
          canvas.drawImage(picture, 0, 0);
          const pixels = canvas.getImageData(0, 0, picture.width, picture.height).data;
          return pixels.reduce((sum, part) => sum + part, 0) / pixels.length;
        })()`);
      };

      // The video waits for the Person, is silent and has captions.
      const video = () => page.evaluate<object>(`(({ paused, autoplay, muted, controls, currentTime }) => (
        { paused, autoplay, muted, controls, currentTime }))(document.querySelector('video'))`);
      assert.deepEqual(await video(), { paused: true, autoplay: false, muted: true, controls: false, currentTime: 0 },
        'The first picture should show the Dock, with nothing over it');
      assert.ok(!requests.some((url) => url.endsWith('.mp4')), 'The video should load only when it is played');
      // The controls stay while a mouse rests on the video. This Person uses the keyboard only.
      await moveRealMouse(0, 0);
      await page.evaluate(`document.querySelector('.play').focus()`);
      await page.keys(enter);
      await waitFor(() => page.evaluate<number>(`document.querySelector('video').currentTime`), (time) => time > 0.2, 'The video should play');
      assert.partialDeepStrictEqual(await video(), { muted: true, controls: true });
      const label = () => page.evaluate<string>(`document.activeElement.textContent`);
      assert.equal(await label(), 'Pause the demo');
      // A picture of the Dock in the video, which the browser's controls cover until they fade.
      await page.evaluate(`document.querySelector('video').currentTime = 5`);
      await waitFor(dockBrightness, (light) => light > 200, 'The controls should fade and show the Dock in the video');
      await page.keys(enter);
      await waitFor(label, (text) => text === 'Play the demo', 'The button should pause the video and offer to play it');
      assert.partialDeepStrictEqual(await video(), { paused: true, controls: false });
      assert.equal(await page.evaluate(`document.querySelector('video').textTracks[0].cues.length`), 5);

      await delay(500); // A late request would come after the load.
      harness.browser.onEvent = undefined;
      assert.deepEqual([...new Set(requests.filter((url) => !url.startsWith(site.url)))], []);
      assert.deepEqual(problems, []);
      t.diagnostic(`${requests.length} requests, all to the site`);
    });
  } finally {
    site.close();
  }
});

/** Text whose contrast with the colour behind it is below 4.5 to 1. */
function lowContrast(page: { evaluate<T>(expression: string): Promise<T> }) {
  return page.evaluate<string[]>(`(() => {
    const canvas = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
    const pixel = (...colors) => {
      canvas.clearRect(0, 0, 1, 1);
      for (const color of colors) { canvas.fillStyle = color; canvas.fillRect(0, 0, 1, 1); }
      return [...canvas.getImageData(0, 0, 1, 1).data];
    };
    const light = (color) => color.slice(0, 3).map((part) => part / 255)
      .map((part) => part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4)
      .reduce((sum, part, index) => sum + part * [0.2126, 0.7152, 0.0722][index], 0);
    const low = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const text = walker.currentNode.textContent.trim();
      const parent = walker.currentNode.parentElement;
      if (!text || !parent.checkVisibility() || parent.closest('video')) continue;
      const behind = [];
      const worst = [];
      for (let part = parent; part; part = part.parentElement) {
        behind.unshift(getComputedStyle(part).backgroundColor);
        if (part.matches('.top, .dock')) worst.push(['#000', ...behind], ['#fff', ...behind]);
      }
      const ratio = Math.min(...[behind, ...worst].map((layers) => {
        const pair = [light(pixel(...layers)), light(pixel(...layers, getComputedStyle(parent).color))].sort((a, b) => b - a);
        return (pair[0] + 0.05) / (pair[1] + 0.05);
      }));
      if (ratio < 4.5) low.push(text.slice(0, 40) + ' ' + ratio.toFixed(2));
    }
    return low;
  })()`);
}
