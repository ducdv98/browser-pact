import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { captureBetweenPauses, firefoxShot } from '../../extension/src/background/firefox-capture.ts';

function tabAt(t: TestContext, url: string) {
  Object.defineProperty(globalThis, 'chrome', { configurable: true, value: {
    scripting: { executeScript: async () => { throw new Error('No script runs here.'); } },
    tabs: { get: async () => ({ url, width: 800, height: 600 }) },
    runtime: { getURL: (path: string) => 'moz-extension://own/' + path },
  } });
  t.after(() => Reflect.deleteProperty(globalThis, 'chrome'));
}

const shot = () => firefoxShot(1, { tabId: 1 }, async () => {}, new AbortController().signal);

test('A page that Firefox does not measure is not captured with a made-up scroll and density', async (t) => {
  tabAt(t, 'https://example.test/');
  await assert.rejects(shot(), /could not measure the page/i);
});

test('A blank page, which runs no script, is captured at the size of its view', async (t) => {
  for (const url of ['about:blank', 'moz-extension://own/firefox-tab.html#1']) {
    tabAt(t, url);
    // It gets as far as the capture, which this build of the platform does not have.
    await assert.rejects(shot(), /captures through the debugger/i);
  }
});

test('A Pause at any time of a capture, its first check too, takes it again', async () => {
  for (const at of ['check', 'capture'] as const) {
    const executor = { pauses: 0 };
    let checks = 0;
    let captures = 0;
    const result = await captureBetweenPauses(executor, async () => {},
      async () => { if (at === 'check' && ++checks === 1) executor.pauses++; },
      async () => { if (++captures === 1 && at === 'capture') executor.pauses++; return captures; });
    assert.equal(result, 2, at);
  }
});
