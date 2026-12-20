import assert from 'node:assert/strict';
import { test } from 'node:test';
import { expectToolError, toolResult, waitFor } from './g1-tools.ts';
import { brokerError, center, keyStep, openBrokerPage, openPage } from './g2-tools.ts';
import { withHarness } from './harness.ts';

for (const inFrame of [false, true]) {
  test(`reports Chrome's HTTP sign-in dialog with input targeted at the ${inFrame ? 'frame' : 'top document'}`, async () => {
    await withHarness({}, async (harness) => {
      const url = `${harness.urls.main}/blocked-input.html${inFrame ? '?frame=1' : ''}`;
      const { page, call, spaceId } = await openPage(harness, 'Chrome-blocked input', url);
      const win = inFrame ? 'document.querySelector("iframe").contentWindow' : 'window';
      const target = `${win}.document.querySelector("#key-target")`;

      toolResult(await harness.callTool(0, 'space_handoff', { spaceId, reason: 'Verify tab-modal input' }));
      await page.evaluate(`${target}.focus()`);
      await page.keys({ key: 'a', code: 'KeyA', text: 'a' });
      assert.equal(await page.evaluate(`${target}.value`), 'a');
      await page.evaluate(`${win}.challenge()`);
      await waitFor(async () => {
        await page.evaluate(`${target}.value = 'a'`);
        await page.keys({ key: 'b', code: 'KeyB', text: 'b' });
        return page.evaluate<string>(`${target}.value`);
      }, (value) => value === 'a', 'The real Chrome dialog should block trusted input');

      toolResult(await harness.callTool(0, 'space_resume', { spaceId }));
      const error = expectToolError(await call('press', { keys: 'Q' }), 'INPUT_BLOCKED');
      assert.match(error, /hand off/i);
      assert.match(error, /retry/i);
      assert.doesNotMatch(error, /check.*before retry|\bQ\b/);
      const mouse = expectToolError(await call('click', {
        target: inFrame ? '#frame-press-target' : '#press-target',
      }), 'INPUT_BLOCKED');
      assert.match(mouse, /hand off/i);
      assert.equal(await page.evaluate(`${target}.value`), 'a');

      await page.evaluate(`${win}.document.querySelector('#picker').focus()`);
      toolResult(await call('press', { keys: 'a' }));
    });
  });
}

test('blocked input after an earlier dispatched key advises checking before retrying', async () => {
  await withHarness({}, async (harness) => {
    const { page, batch } = await openBrokerPage(harness, 'Partly blocked input', `${harness.urls.main}/blocked-input.html`);
    await page.evaluate(`(() => {
      const field = document.querySelector('#key-target');
      field.focus();
      field.addEventListener('keyup', challenge, { once: true });
    })()`);
    const error = brokerError(await batch([
      keyStep('keyDown', 'a'), keyStep('keyUp', 'a'), keyStep('keyDown', 'q', 800), keyStep('keyUp', 'q'),
    ]), 'INPUT_BLOCKED');
    assert.match(error.message, /check.*before retry/i);
    assert.doesNotMatch(error.message, /\bq\b/i);
    assert.equal(await page.evaluate('document.querySelector("#key-target").value'), 'a');
  });
});

test('a render-blocking stylesheet does not turn a delivered click into INPUT_BLOCKED', async () => {
  await withHarness({}, async (harness) => {
    const { page, action } = await openPage(harness, 'Rendering input', `${harness.urls.main}/render-blocked.html`, 'commit');
    await waitFor(() => page.evaluate('Boolean(document.querySelector("#render-target"))'), Boolean, 'The target should be parsed');
    assert.notEqual(await page.evaluate('document.readyState'), 'complete');
    const { x, y } = await center(page, '#render-target');
    await action('click', { target: `${x},${y}` });
    assert.equal(await page.evaluate('document.querySelector("output").value'), 'trusted click through render delay');
  });
});
