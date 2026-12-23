import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { waitFor } from './g1-tools.ts';
import { withHarness } from './harness.ts';
import { serveSite } from './site-server.ts';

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
      const driving = await state();
      assert.match(driving.edge, /232, 50, 79/);
      assert.equal(driving.focus, 'Take over');
      await page.keys(enter);
      const yours = await state();
      assert.equal(yours.edge, 'none');
      assert.deepEqual([yours.dock, yours.focus], ['You’re in control', 'Give back']);
      await page.keys(enter);
      assert.deepEqual(await state(), driving);
      await page.keys(tab, enter);
      const paused = await state();
      assert.match(paused.edge, /238, 154, 40/);
      assert.equal(paused.focus, 'Resume');
      await page.keys(enter);
      assert.deepEqual(await state(), driving);
      assert.equal(await page.evaluate(`document.getAnimations().length`), 0, 'Nothing should move with reduced motion');

      // The video waits for the Person, is silent and has captions.
      const video = () => page.evaluate<object>(`(({ paused, autoplay, muted, controls, currentTime }) => (
        { paused, autoplay, muted, controls, currentTime }))(document.querySelector('video'))`);
      assert.deepEqual(await video(), { paused: true, autoplay: false, muted: true, controls: false, currentTime: 0 },
        'The first picture should show the Dock, with nothing over it');
      assert.ok(!requests.some((url) => url.endsWith('.mp4')), 'The video should load only when it is played');
      await page.evaluate(`document.querySelector('.play').focus()`);
      await page.keys(enter);
      await waitFor(() => page.evaluate<number>(`document.querySelector('video').currentTime`), (time) => time > 0.2, 'The video should play');
      assert.partialDeepStrictEqual(await video(), { muted: true, controls: true });
      assert.equal(await page.evaluate(`document.activeElement.localName`), 'video');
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
      for (let part = parent; part; part = part.parentElement) behind.unshift(getComputedStyle(part).backgroundColor);
      const pair = [light(pixel(...behind)), light(pixel(...behind, getComputedStyle(parent).color))].sort((a, b) => b - a);
      const ratio = (pair[0] + 0.05) / (pair[1] + 0.05);
      if (ratio < 4.5) low.push(text.slice(0, 40) + ' ' + ratio.toFixed(2));
    }
    return low;
  })()`);
}
