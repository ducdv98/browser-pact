import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { expectToolError, waitFor } from './g1-tools.ts';
import { openPage } from './g2-tools.ts';
import { extensionWorker, focusWindow, openOverview } from './g3-tools.ts';
import { withHarness } from './harness.ts';
import { dockOn } from './person.ts';

/** Reads the page as the Person has it. A new Wayland window is a little smaller at first, so wait until its size stays. */
async function readSettled<T>(read: () => Promise<T>) {
  let value = await read();
  for (let since = performance.now(); performance.now() - since < 1_000;) {
    await delay(50);
    const next = await read();
    if (JSON.stringify(next) !== JSON.stringify(value)) since = performance.now();
    value = next;
  }
  return value;
}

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
    const normal = await readSettled(read);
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

test('a capture in flight does not keep device emulation from the Agent or leave it to the Person', { timeout: 120_000 }, async () => {
  await withHarness({}, async (harness) => {
    const { page, action, call, readSpace, spaceId, windowId } = await openPage(harness, 'Emulation and capture', `${harness.urls.main}/waits.html`);
    const read = () => page.evaluate<[number, number, number, string]>('[innerWidth, innerHeight, devicePixelRatio, navigator.userAgent]');
    const normal = await readSettled(read);
    await action('emulate', { device: 'iPhone 15' });
    const phone = await read();
    assert.deepEqual(phone.slice(0, 3), [393, 852, 3]);
    const overview = await openOverview(harness);
    // Chrome can keep the old size of a page in a covered window until the window is in front again.
    await focusWindow(harness, windowId);
    const person = (name: string) => overview.evaluate(`chrome.runtime.sendMessage(${JSON.stringify({ type: 'overview-action', action: name, spaceId })})`);
    const worker = await extensionWorker(harness);
    // The page is busy for a while from each capture on, so Chrome cannot draw it and the capture goes on for as long.
    await worker.evaluate(`{
      const send = chrome.debugger.sendCommand.bind(chrome.debugger);
      globalThis.capturing = 0;
      chrome.debugger.sendCommand = (target, method, params) => {
        // The overview takes its own pictures, which are optimized for speed. They would keep the page busy without an end.
        if (method !== 'Page.captureScreenshot' || params.optimizeForSpeed) return send(target, method, params);
        capturing += 1;
        void send(target, 'Runtime.evaluate', { expression: 'for (const end = performance.now() + 1500; performance.now() < end;);' }).catch(() => undefined);
        return send(target, method, params).finally(() => { capturing -= 1; });
      };
    }`);
    const capturing = () => worker.evaluate<number>('capturing');
    /** Takes over during a capture, and again if a busy machine was too late. With \`back\`, gives control back before its end. */
    const takeOverInCapture = async (back: boolean) => {
      for (let attempt = 1; ; attempt += 1) {
        const shot = call('screenshot', { format: 'png' });
        await waitFor(capturing, (count) => count > 0, 'The capture should begin');
        assert.deepEqual(await person('takeover'), { ok: true });
        if (back) assert.deepEqual(await person('giveBack'), { ok: true });
        const inTime = await capturing() > 0;
        await shot;
        if (inTime) return;
        assert.ok(attempt < 10, 'The capture never went on until the Person had acted');
        if (!back) await person('giveBack');
        await waitFor(read, (value) => String(value) === String(phone), 'The Agent should have its device back');
      }
    };
    const settled = async (expected: unknown[], message: string) => {
      await waitFor(capturing, (count) => count === 0, 'The capture should end');
      await waitFor(read, (value) => String(value) === String(expected), message);
    };

    await takeOverInCapture(false);
    await settled(normal, 'Take over must lift the emulation when the capture is over');
    assert.deepEqual(await person('giveBack'), { ok: true });
    await waitFor(readSpace, (space) => space?.control === 'AGENT_CONTROL', 'Give back should restore ownership');
    await settled(phone, 'Give back must apply the emulation again');

    await takeOverInCapture(true);
    await settled(phone, 'Give back during the capture must apply the emulation again');
    // Nothing that was put off may lift it later: the Agent still has the device after its next capture.
    await action('screenshot', { format: 'png' });
    await settled(phone, 'The emulation must stay');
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
