import assert from 'node:assert/strict';
import { test } from 'node:test';
import { expectToolError } from './g1-tools.ts';
import { center, openPage } from './g2-tools.ts';
import { withHarness } from './harness.ts';
import { dockOn } from './person.ts';

test('racing trusted presses and releases never redirect the Agent click to the Person target', async () => {
  await withHarness({}, async (harness) => {
    const { page, call, action } = await openPage(harness, 'Mouse race', `${harness.urls.main}/input.html`);
    const human = await center(page, '#human');
    const agent = await center(page, '#agent');
    await action('click', { target: '#agent' });
    assert.equal(await page.evaluate('document.querySelector("#status").value'), 'Agent target clicked');
    assert.deepEqual(await page.evaluate('observed.mouse.map(x => [x.type, x.id])'), [
      ['mousedown', 'agent'], ['mouseup', 'agent'], ['click', 'agent'],
    ]);

    for (const releaseAt of [human, agent]) {
      await page.evaluate('observed.mouse.length = 0');
      const result = await Promise.all([
        call('click', { target: '#agent', clickCount: 3, humanlike: true }),
        (async () => {
          for (let i = 0; i < 36; i++) {
            await page.pressMouse(human);
            await page.releaseMouse(releaseAt);
          }
        })(),
      ]).then(([click]) => click);

      const events = await page.evaluate<{ type: string; id: string }[]>('observed.mouse');
      assert.ok(events.every(({ id }) => id === 'agent'), JSON.stringify(events));
      const activations = events.filter(({ type }) => type === 'click');
      if (typeof result === 'string') {
        const error = expectToolError(result, 'INPUT_INTERRUPTED');
        assert.match(error, /no click event reached the page|the click could not be confirmed/);
        assert.match(error, /press and release/);
        assert.match(error, /check.*page.*retry/i);
        assert.ok(events.some(({ type }) => type === 'mousedown'));
        assert.ok(events.some(({ type }) => type === 'mouseup'));
        assert.ok(activations.length < 3);
      } else {
        assert.equal(activations.length, 3);
      }
    }

    await dockOn(page).click('Take over');
    await page.click(human);
    assert.equal(await page.evaluate('observed.mouse.filter(x => x.id === "human" && x.type === "click").length'), 1);
  });
});

test('label forwarding and keyboard activation retain trusted clicks', async () => {
  await withHarness({}, async (harness) => {
    const { page, action } = await openPage(harness, 'Forwarded activations', `${harness.urls.main}/input.html`);
    await action('click', { target: '#label' });
    assert.equal(await page.evaluate('document.querySelector("#check").checked'), true);
    await action('press', { keys: 'Space' });
    assert.equal(await page.evaluate('document.querySelector("#check").checked'), false);
    assert.deepEqual(await page.evaluate('observed.mouse.filter(x => x.type === "click").map(x => [x.id, x.detail])'), [
      ['label', 1], ['check', 1], ['check', 0],
    ]);
  });
});
