// Hooks: overview-root is the themed page surface with data-theme=light|dark.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { waitFor } from './g1-tools.ts';
import { hook, openOverview } from './g3-tools.ts';
import { withHarness } from './harness.ts';

test('the open Overview follows light and dark preferences live', async () => {
  await withHarness({}, async (harness) => {
    const page = await openOverview(harness);
    const root = JSON.stringify(hook('overview-root'));
    const setTheme = (value: string) =>
      page.command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
    const theme = () => page.evaluate<{ name: string; background: string; foreground: string } | null>(`(() => {
      const element = document.querySelector(${root});
      if (!element) return null;
      const { backgroundColor, color } = getComputedStyle(element);
      return { name: element.dataset.theme, background: backgroundColor, foreground: color };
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
  });
});
