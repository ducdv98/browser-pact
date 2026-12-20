import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { brokerError, brokerResult, keyStep, openBrokerPage } from './g2-tools.ts';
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
