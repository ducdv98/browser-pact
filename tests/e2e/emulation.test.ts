import assert from 'node:assert/strict';
import { test } from 'node:test';
import { expectToolError, waitFor } from './g1-tools.ts';
import { openPage } from './g2-tools.ts';
import { focusWindow } from './g3-tools.ts';
import { withHarness } from './harness.ts';
import { dockOn } from './person.ts';

test('device emulation is lifted on Take over, reapplied on Give back, and cleared by reset', async () => {
  await withHarness({}, async (harness) => {
    const { page, action, call, readSpace, windowId } = await openPage(harness, 'Device emulation', `${harness.urls.main}/waits.html`);
    const read = () => page.evaluate<{
      width: number; height: number; dpr: number; ua: string; touch: number; dark: boolean; online: boolean;
    }>(`({
      width: innerWidth, height: innerHeight, dpr: devicePixelRatio, ua: navigator.userAgent,
      touch: navigator.maxTouchPoints, dark: matchMedia('(prefers-color-scheme: dark)').matches,
      online: navigator.onLine,
    })`);
    const normal = await read();
    await action('emulate', { device: 'iPhone 15', colorScheme: 'dark', offline: true });
    const phone = await read();
    assert.deepEqual([phone.width, phone.height, phone.dpr, phone.dark, phone.online], [393, 852, 3, true, false]);
    assert.match(phone.ua, /iPhone/);
    assert.ok(phone.touch > 0);

    const dock = dockOn(page);
    await dock.click('Take over');
    await waitFor(read, (value) => JSON.stringify(value) === JSON.stringify(normal), 'Take over must restore native settings');
    expectToolError(await call('emulate', { reset: true }), 'USER_IN_CONTROL');
    // Chrome can hold back the resize event, and so the Dock's move, until the covered window is in front.
    await focusWindow(harness, windowId);
    await dock.click('Give back');
    await waitFor(readSpace, (space) => space?.control === 'AGENT_CONTROL', 'Give back should restore ownership');
    await waitFor(read, (value) => JSON.stringify(value) === JSON.stringify(phone), 'Give back must reapply emulation');

    await action('emulate', { width: 740, height: 510, deviceScaleFactor: 2, userAgent: 'Fixture browser', touch: false, offline: false });
    const resized = await read();
    assert.deepEqual([resized.width, resized.height, resized.dpr, resized.ua, resized.touch, resized.online],
      [740, 510, 2, 'Fixture browser', 0, true]);
    await action('emulate', { reset: true });
    assert.deepEqual(await read(), normal);
  });
});

test('request mocking covers cross-site frames and is lifted and reapplied with control', async () => {
  await withHarness({}, async (harness) => {
    const frame = `${harness.urls.localhost}/frame.html?name=intercept-child`;
    const { page, action, call, readSpace } = await openPage(harness, 'Frame request mocking',
      `${harness.urls.main}/waits.html?${new URLSearchParams({ frame })}`);
    await action('intercept', {
      action: 'add', urlPattern: '*/order-api?*', status: 202, body: 'mocked', contentType: 'text/plain',
    });
    // The cross-site frame can still be loading when the page itself is ready.
    const child = await waitFor(async () => (await action<{ frames: { url: string; frameId: string }[] }>('frames'))
      .frames.find(({ url }) => url === frame), Boolean, 'The cross-site frame should be listed');
    assert.ok(child);
    const fetchResult = 'fetch("/order-api?source=frame").then(async response => [response.status, await response.text()])';
    assert.deepEqual(await call('evaluate', { frameId: child.frameId, expression: fetchResult }), [202, 'mocked']);
    const dock = dockOn(page);
    await dock.click('Take over');
    const childPage = await harness.person.connectFrame(frame);
    assert.deepEqual(await waitFor(() => childPage.evaluate(fetchResult),
      (value) => Array.isArray(value) && value[0] === 200, 'Take over must lift interception'), [200, '{"saved":true}']);
    await dock.click('Give back');
    await waitFor(readSpace, (space) => space?.control === 'AGENT_CONTROL', 'Give back should restore ownership');
    assert.deepEqual(await waitFor(() => call('evaluate', { frameId: child.frameId, expression: fetchResult }),
      (value) => Array.isArray(value) && value[0] === 202, 'Give back must reapply interception'), [202, 'mocked']);
    await action('intercept', { action: 'clear' });
    assert.deepEqual(await call('evaluate', { frameId: child.frameId, expression: fetchResult }), [200, '{"saved":true}']);
  });
});
