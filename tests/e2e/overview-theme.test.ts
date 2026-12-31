// Hooks: overview-root is the themed page surface with data-theme=light|dark.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSpace, waitFor } from './g1-tools.ts';
import { clickAt, hook, openOverview, textAt } from './g3-tools.ts';
import { withHarness } from './harness.ts';

test('the open Overview follows light and dark preferences live', async () => {
  await withHarness({}, async (harness) => {
    const page = await openOverview(harness);
    const root = JSON.stringify(hook('overview-root'));
    const setTheme = (value: string) =>
      page.command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
    const theme = () => page.evaluate<{
      name: string; background: string; foreground: string; image: string; rail: string; blur: string;
    } | null>(`(() => {
      const element = document.querySelector(${root});
      if (!element) return null;
      const { backgroundColor, color, backgroundImage } = getComputedStyle(element);
      const header = getComputedStyle(document.querySelector('header'));
      return { name: element.dataset.theme, background: backgroundColor, foreground: color, image: backgroundImage,
        rail: header.backgroundColor, blur: header.backdropFilter };
    })()`);

    await setTheme('light');
    const light = await waitFor(theme, (value) => value?.name === 'light', 'The Overview should start in light mode');
    await page.evaluate('window.themeChangeSentinel = true');
    await setTheme('dark');
    const dark = await waitFor(theme, (value) => value?.name === 'dark', 'The open Overview should switch to dark');
    assert.ok(light && dark);
    assert.notEqual(light.background, dark.background);
    assert.notEqual(light.foreground, dark.foreground);
    assert.equal(await page.evaluate('window.themeChangeSentinel'), true);
    await setTheme('light');
    assert.deepEqual(await waitFor(theme, (value) => value?.name === 'light', 'Theme should switch back live'), light);
    assert.deepEqual(light, { name: 'light', background: 'rgb(246, 247, 243)', foreground: 'rgb(32, 39, 34)',
      image: 'none', rail: 'rgb(238, 240, 235)', blur: 'none' });
    assert.deepEqual(dark, { name: 'dark', background: 'rgb(16, 20, 21)', foreground: 'rgb(221, 227, 223)',
      image: 'none', rail: 'rgb(21, 25, 26)', blur: 'none' });
  });
});

test('Overview cards, filters and dialogs fit at 320px and stay legible in forced colours', async () => {
  await withHarness({}, async (harness) => {
    const page = await openOverview(harness);
    await page.command('Emulation.setDeviceMetricsOverride', { width: 320, height: 740, deviceScaleFactor: 1, mobile: false });
    await page.command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
    const name = 'A'.repeat(80);
    const url = `${harness.urls.main}/reply-size-console.html`;
    assert.equal((await fetch(url, { method: 'HEAD' })).status, 200, 'The Space fixture should be served');
    await createSpace(harness, 0, name, url);
    await waitFor(() => textAt(page, hook('space-name')), (value) => value === name, 'Render the full Space name');
    assert.equal(await textAt(page, hook('space-address')), new URL(url).host + new URL(url).pathname);

    const style = (selector: string, properties: string[]) => page.evaluate<string[]>(`(() => {
      const style = getComputedStyle(document.querySelector(${JSON.stringify(selector)}));
      return ${JSON.stringify(properties)}.map(name => style.getPropertyValue(name));
    })()`);
    const checkWidth = async () => {
      const [content, viewport, window] = await page.evaluate<number[]>(
        '[document.documentElement.scrollWidth, document.documentElement.clientWidth, innerWidth]',
      );
      assert.equal(window, 320);
      assert.equal(content, viewport, 'The Overview should fit without horizontal scrolling');
    };
    await checkWidth();
    assert.ok(await page.evaluate<boolean>(`(() => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelector(${JSON.stringify(hook('space-address'))}));
      return range.getClientRects().length > 1;
    })()`), 'The Space address should wrap at phone width');
    const titleAndSwitch = await page.evaluate<boolean>(`(() => {
      const title = document.querySelector('header h1').getBoundingClientRect();
      const toggle = document.querySelector(${JSON.stringify(hook('notify-me'))}).getBoundingClientRect();
      return toggle.left > title.left && toggle.top <= title.top && toggle.bottom >= title.bottom;
    })()`);
    assert.equal(titleAndSwitch, true, 'Keep Notify me beside the title at phone width');
    assert.deepEqual(await style(hook('space-card'), ['border-top', 'border-radius', 'backdrop-filter', 'box-shadow']),
      ['1px solid rgb(217, 222, 214)', '6px', 'none', 'none']);
    assert.deepEqual(await style(hook('new-space'), ['border-top-style']), ['dashed']);
    assert.match((await style(hook('space-address'), ['font-family']))[0], /^ui-monospace/);
    assert.deepEqual(await style(hook('filter-all'), ['border-bottom', 'background-color']),
      ['2px solid rgb(33, 99, 91)', 'rgba(0, 0, 0, 0)']);

    await clickAt(page, hook('space-menu'));
    await waitFor(() => textAt(page, hook('space-rename')), Boolean, 'Open the card menu');
    assert.deepEqual(await style('.menu-items', ['background-color', 'backdrop-filter']), ['rgb(246, 247, 243)', 'none']);
    await checkWidth();
    await clickAt(page, hook('space-rename'));
    assert.deepEqual(await style('dialog', ['background-color', 'backdrop-filter']), ['rgb(246, 247, 243)', 'none']);
    await checkWidth();

    await page.command('Emulation.setEmulatedMedia', { features: [
      { name: 'prefers-color-scheme', value: 'light' }, { name: 'forced-colors', value: 'active' },
    ] });
    // The emulated palette can resolve CanvasText and ButtonText to the same RGB value.
    const filterColors = await page.evaluate<string[]>(`(() => {
      const forcedColors = [...document.styleSheets[0].cssRules]
        .find(rule => rule.conditionText === '(forced-colors: active)');
      return [...forcedColors.cssRules]
        .filter(rule => rule.selectorText?.startsWith('.filters button'))
        .map(rule => rule.style.color);
    })()`);
    assert.deepEqual(filterColors, ['canvastext', 'canvastext']);
    const [dialogFill] = await style('dialog', ['background-color']);
    const [confirmFill, confirmText] = await style(hook('confirm'), ['background-color', 'color']);
    assert.notEqual(confirmFill, dialogFill);
    assert.notEqual(confirmFill, confirmText);
    await clickAt(page, hook('cancel'));
    const [cardFill] = await style(hook('space-card'), ['background-color']);
    const [primaryFill, primaryText] = await style(hook('space-primary'), ['background-color', 'color']);
    assert.notEqual(primaryFill, cardFill);
    assert.notEqual(primaryFill, primaryText);
    assert.notDeepEqual(await style(hook('filter-all'), ['border-bottom-color']),
      await style(hook('filter-paused'), ['border-bottom-color']));
  });
});
