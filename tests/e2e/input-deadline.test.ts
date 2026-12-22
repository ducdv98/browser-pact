import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { expectToolError } from './g1-tools.ts';
import { brokerError, brokerResult, keyStep, openBrokerPage, openPage } from './g2-tools.ts';
import { extensionWorker } from './g3-tools.ts';
import { withHarness } from './harness.ts';

test('a deadline with partial dispatch reports the exact count and prevents the remainder from typing', async () => {
  await withHarness({}, async (harness) => {
    const { page, batch } = await openBrokerPage(harness, 'Dispatch deadline', `${harness.urls.main}/input.html`);
    await page.evaluate('document.querySelector("#editor").focus()');

    const lateSteps = [keyStep('keyDown', 'b', 900), keyStep('keyUp', 'b')];
    const result = await batch([keyStep('keyDown', 'a'), keyStep('keyUp', 'a'), ...lateSteps], 500);
    const interrupted = brokerError(result, 'INPUT_INTERRUPTED');
    assert.equal(interrupted.data?.dispatched, 2);
    assert.match(interrupted.message, /check.*page/i);
    await delay(950);
    assert.equal(await page.evaluate('document.querySelector("#editor").value'), 'a');

    brokerResult(await batch([keyStep('keyDown', 'c'), keyStep('keyUp', 'c')]));
    assert.equal(await page.evaluate('document.querySelector("#editor").value'), 'ac');
  });
});

test('an expired deadline before the first dispatch is a retryable timeout and sends no input', async () => {
  await withHarness({}, async (harness) => {
    const { page, batch } = await openBrokerPage(harness, 'Undispatched deadline', `${harness.urls.main}/input.html`);
    await page.evaluate('document.querySelector("#editor").focus()');
    const error = brokerError(await batch([keyStep('keyDown', 'z', 700), keyStep('keyUp', 'z')], 200), 'TIMEOUT');
    assert.match(error.message, /retry/i);
    await delay(750);
    assert.deepEqual(await page.evaluate('[document.querySelector("#editor").value, observed.keys]'), ['', []]);
  });
});

test('a step that a busy page or browser takes late reaches the page once, or the Agent hears that it did not', async () => {
  await withHarness({}, async (harness) => {
    const { page, action, call, tabId } = await openPage(harness, 'Late input', `${harness.urls.main}/input.html`);
    const worker = await extensionWorker(harness);
    // Make one step late: a busy page handles it after its permit ended, a busy browser takes it after that.
    await worker.evaluate(`{
      const send = chrome.debugger.sendCommand.bind(chrome.debugger);
      chrome.debugger.sendCommand = async (target, method, params) => {
        const late = globalThis.late;
        if (target.tabId === ${tabId} && late?.step === (params?.type ?? method)) {
          globalThis.late = undefined;
          if (late.busy === 'page') {
            void send(target, 'Runtime.evaluate', {
              expression: '{ const end = performance.now() + 2000; while (performance.now() < end); }',
            });
          }
          await new Promise((resolve) => setTimeout(resolve, late.busy === 'page' ? 50 : 1600));
        }
        return send(target, method, params);
      };
    }`);
    const prepare = async (busy: string, step: string) => {
      await page.evaluate(`{
        observed.keys.length = 0; observed.mouse.length = 0;
        document.querySelector("#editor").value = ""; document.querySelector("#editor").focus();
      }`);
      await worker.evaluate(`globalThis.late = ${JSON.stringify({ busy, step })}`);
    };
    const check = async (seen: string[], value: string, message: string) => {
      assert.equal(await worker.evaluate('globalThis.late === undefined'), true, `The step was never late: ${message}`);
      assert.deepEqual(await page.evaluate(`[
        [...observed.keys, ...observed.mouse].map(({ type }) => type), document.querySelector("#editor").value,
      ]`), [seen, value], message);
    };
    const click = ['mousedown', 'mouseup', 'click'];
    for (const [busy, step, tool, args, seen, value] of [
      ['page', 'keyDown', 'press', { keys: 'a' }, ['keydown', 'keyup'], 'a'],
      ['page', 'keyUp', 'press', { keys: 'a' }, ['keydown', 'keyup'], 'a'],
      ['page', 'mousePressed', 'click', { target: '#agent' }, click, ''],
      ['page', 'mouseReleased', 'click', { target: '#agent' }, click, ''],
      ['page', 'Input.insertText', 'type', { text: 'a' }, [], 'a'],
      ['browser', 'keyDown', 'press', { keys: 'a' }, ['keydown', 'keyup'], 'a'],
      ['browser', 'keyUp', 'press', { keys: 'a' }, ['keydown', 'keyup'], 'a'],
      ['browser', 'Input.insertText', 'type', { text: 'a' }, [], 'a'],
    ] as const) {
      await prepare(busy, step);
      await action(tool, args);
      await check([...seen], value, `${step} on a busy ${busy}`);
    }

    // Chrome already counts the button as pressed, so a mouse step is not sent again.
    await prepare('browser', 'mousePressed');
    expectToolError(await call('click', { target: '#agent' }), 'INPUT_INTERRUPTED');
    assert.ok(!(await page.evaluate<string[]>('observed.mouse.map(({ type }) => type)')).includes('mousedown'));
    await prepare('none', 'none');
    await action('click', { target: '#agent' });
    assert.deepEqual(await page.evaluate('observed.mouse.map(({ type }) => type)'), click);
  });
});
