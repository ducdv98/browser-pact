import assert from 'node:assert/strict';
import { test } from 'node:test';
import { expectToolError, waitFor } from './g1-tools.ts';
import { brokerError, keyStep, openBrokerPage, openPage } from './g2-tools.ts';
import { withHarness } from './harness.ts';

test('navigation after a dispatched key stops the batch and never types into the new document', async () => {
  await withHarness({}, async (harness) => {
    const { page, batch } = await openBrokerPage(harness, 'Navigate during input', `${harness.urls.main}/input.html?navigate=1`);
    await page.evaluate('document.querySelector("#editor").focus()');
    const failed = await batch([keyStep('keyDown', 'a'), keyStep('keyUp', 'a'), keyStep('keyDown', 'b', 300), keyStep('keyUp', 'b')]);
    const error = brokerError(failed, 'INPUT_INTERRUPTED');
    assert.equal(error.data?.dispatched, 2);
    assert.match(error.message, /check.*page/i);
    await waitFor(() => page.evaluate('location.pathname'), (path) => path === '/input-next.html', 'Input should navigate');
    assert.deepEqual(await page.evaluate('[sessionStorage.getItem("oldEditor"), document.querySelector("#fresh").value, newKeys]'),
      ['a', '', []]);
  });
});

test('typing refuses a target that redirects focus before input', async () => {
  await withHarness({}, async (harness) => {
    const { page, call } = await openPage(harness, 'Focus moved', `${harness.urls.main}/input.html`);
    const error = expectToolError(await call('type', {
      target: '#move-focus', text: 'private characters', clear: true,
    }), 'ELEMENT_NOT_ACTIONABLE');
    assert.match(error, /focus.*other/i);
    assert.doesNotMatch(error, /private characters/);
    assert.deepEqual(await page.evaluate('[document.activeElement.id, document.querySelector("#other").value, observed.keys]'),
      ['other', '', []]);
  });
});
