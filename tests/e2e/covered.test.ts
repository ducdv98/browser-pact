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

for (let round = 0; round < 10; round++) test(`covered ${round}`, { timeout: 120_000 }, async () => {
  await withHarness({}, async (harness) => {
    const { page, action, call, readSpace, spaceId, windowId } = await openPage(harness, 'Emulation and capture', `${harness.urls.main}/waits.html`);
    const read = () => page.evaluate<[number, number, number, string]>('[innerWidth, innerHeight, devicePixelRatio, navigator.userAgent]');
    const normal = await readSettled(read);
    await action('emulate', { device: 'iPhone 15' });
    const phone = await read();
    assert.deepEqual(phone.slice(0, 3), [393, 852, 3]);
    const overview = await openOverview(harness);
    const person = (name: string) => overview.evaluate(`chrome.runtime.sendMessage(${JSON.stringify({ type: 'overview-action', action: name, spaceId })})`);
    const worker = await extensionWorker(harness);
    // The page is busy for a while from each capture on, so Chrome cannot draw it and the capture goes on for as long.
    await worker.evaluate(`{
      const send = chrome.debugger.sendCommand.bind(chrome.debugger);
      globalThis.capturing = 0;
      chrome.debugger.sendCommand = (target, method, params) => {
        if (method !== 'Page.captureScreenshot') return send(target, method, params);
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
    void readSpace; void settled;
    await waitFor(capturing, (count) => count === 0, 'The capture should end');
    const state = () => page.evaluate<string>('[innerWidth, innerHeight, visibilityState = document.visibilityState, document.hasFocus()].join()');
    const became = async (limit: number) => {
      const from = performance.now();
      while (performance.now() - from < limit) { if (String(await read()) === String(normal)) return Math.round(performance.now() - from); await delay(50); }
      return -1;
    };
    const covered = await became(8_000); const before = await state();
    await focusWindow(harness, windowId);
    const front = await became(8_000);
    console.log(`COVERED normal after ${covered} ms (${before}); in front after ${front} ms (${await state()})`);
    assert.ok(front >= 0, 'In front the page must have its own size');
  });
});
