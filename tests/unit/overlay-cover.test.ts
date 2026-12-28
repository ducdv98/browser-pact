import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { onceCovered } from '../../extension/src/background/overlay-cover.ts';
import { registerOverlay } from '../../extension/src/browser/firefox.ts';

test('nothing connects until the overlay covers the pages, and it is tried again', async () => {
  let attempts = 0;
  let connected = false;
  void onceCovered(async () => { if (++attempts < 3) throw new Error('not yet'); }, 5).then(() => { connected = true; });
  assert.equal(connected, false);
  await delay(100);
  assert.equal(attempts, 3);
  assert.equal(connected, true);

  let covered = false;
  let stuck = true;
  const waiting = onceCovered(async () => { if (!covered) throw new Error('never'); }, 5).then(() => { stuck = false; });
  await delay(50);
  assert.equal(stuck, true);
  covered = true;
  await waiting;
});

function firefoxApi(t: TestContext, options: { failRegister?: boolean; failTab?: number } = {}) {
  const injected: string[] = [];
  Object.defineProperty(globalThis, 'chrome', { configurable: true, value: {
    scripting: {
      getRegisteredContentScripts: async () => [],
      registerContentScripts: async () => { if (options.failRegister) throw new Error('refused'); },
      insertCSS: async () => {},
      executeScript: async ({ target, files }: { target: { tabId: number; frameIds?: number[] }; files?: string[] }) => {
        if (target.tabId === options.failTab) throw new Error('refused');
        if (files) injected.push(`${target.tabId}:${target.frameIds}`);
        // Frame 0 has the overlay already.
        return [{ frameId: 0, result: true }, { frameId: 4, result: false }];
      },
    },
    tabs: { query: async () => [
      { id: 1, url: 'https://example.test/' }, { id: 2, url: 'about:addons' },
      { id: 3, url: 'https://example.test/asleep', discarded: true },
    ] },
  } });
  t.after(() => Reflect.deleteProperty(globalThis, 'chrome'));
  return injected;
}

test('Firefox puts the overlay into the frames of open web pages that do not have it', async (t) => {
  const injected = firefoxApi(t);
  await registerOverlay();
  assert.deepEqual(injected, ['1:4']);
});

test('Firefox reports an overlay it could not register or put into an open web page', async (t) => {
  await t.test('registration', async (t) => {
    firefoxApi(t, { failRegister: true });
    await assert.rejects(registerOverlay(), /refused/);
  });
  await t.test('an open page', async (t) => {
    firefoxApi(t, { failTab: 1 });
    await assert.rejects(registerOverlay(), /refused/);
  });
});
