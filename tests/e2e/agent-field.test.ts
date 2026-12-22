// Closed-shadow hooks: agent-edge (data-tone=red|amber|off), agent-cursor (position at its bounding box),
// agent-label, agent-field (data-renderer=2d|webgl, data-motion=ambient|active|paused|static|cleared,
// data-ripple-count tracks accepted presses), dock. Hidden layers may be removed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toolResult, waitFor } from './g1-tools.ts';
import { center, openPage } from './g2-tools.ts';
import { focusWindow, inspectOverlay, overlayHook, overlayNode } from './g3-tools.ts';
import type { PersonPage } from './g3-tools.ts';
import { withHarness } from './harness.ts';
import { dockOn } from './person.ts';
import { missingFeature } from './placeholder.ts';

async function attribute(page: PersonPage, hook: string, key: string) {
  const node = await overlayHook(page, hook);
  return node ? inspectOverlay<string | null>(page, node.nodeId,
    `function () { return this.getAttribute(${JSON.stringify(key)}); }`) : null;
}

test('the top-frame field follows the Agent, shows presses, and respects control and reduced motion', async () => {
  await withHarness({ chromeArgs: ['--disable-webgl'] }, async (harness) => {
    const frameUrl = `${harness.urls.localhost}/frame.html`;
    const { page, call } = await openPage(harness, 'Agent visuals',
      `${harness.urls.main}/no-webgl.html?frame=${encodeURIComponent(frameUrl)}`);
    const dock = dockOn(page);
    await dock.button('Take over');
    assert.equal(await page.evaluate("document.createElement('canvas').getContext('webgl') === null"), true);
    if (!await overlayHook(page, 'agent-edge')) missingFeature('Agent field overlay');

    // Some runners ask for reduced motion, which this test turns on itself later.
    await page.command('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
    });
    const motion = () => attribute(page, 'agent-field', 'data-motion');
    const tone = () => attribute(page, 'agent-edge', 'data-tone');
    const ripples = async () => Number(await attribute(page, 'agent-field', 'data-ripple-count'));
    await waitFor(tone, (value) => value === 'red', 'Driving should light the edge red');
    await waitFor(motion, (value) => value === 'ambient', 'An idle Agent should have ambient waves');
    assert.equal(await attribute(page, 'agent-field', 'data-renderer'), '2d');

    const child = await harness.person.connectFrame(frameUrl);
    assert.equal(await overlayHook(child, 'agent-field'), undefined);
    assert.equal(await overlayHook(child, 'agent-cursor'), undefined);
    const target = await center(page, '#target');
    const nearTarget = async () => {
      const node = await overlayNode(page, 'agent-cursor');
      return inspectOverlay<number>(page, node.nodeId, `function () {
        const { x, y } = this.getBoundingClientRect();
        return Math.hypot(x - ${target.x}, y - ${target.y});
      }`);
    };
    const before = await ripples();
    toolResult(await call('click', { target: '#target' }));
    await waitFor(nearTarget, (distance) => distance < 12, 'The cursor should settle near the relayed position');
    assert.equal(await page.evaluate("document.querySelector('#count').value"), '1');
    assert.equal(await ripples(), before + 1);
    const label = async () => {
      const node = await overlayHook(page, 'agent-label');
      return node ? inspectOverlay<string | null>(page, node.nodeId, `function () {
        return this.checkVisibility({ opacityProperty: true }) ? this.textContent.trim() : null;
      }`) : null;
    };
    assert.equal(await label(), 'Clicking');
    await waitFor(label, (value) => value === null, 'The action label should fade');

    await page.command('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
    });
    await waitFor(motion, (value) => value === 'static', 'Reduced motion should take effect in the open page');
    const staticRipples = await ripples();
    toolResult(await call('click', { target: '#target' }));
    assert.equal(await ripples(), staticRipples);
    await page.command('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
    });
    await waitFor(motion, (value) => value === 'ambient' || value === 'active', 'The renderer should wake again');

    await dock.click('Pause');
    await waitFor(tone, (value) => value === 'amber', 'Pausing should turn the edge amber');
    await waitFor(motion, (value) => value === 'paused', 'Pausing should freeze the field');
    await dock.click('Resume');
    await dock.click('Take over');
    await waitFor(tone, (value) => value === 'off' || value === null, 'Person control should remove the edge');
    await waitFor(motion, (value) => value === 'cleared' || value === null, 'Person control should clear the field');
  });
});

test('the Dock remains above modal and fullscreen content', async () => {
  await withHarness({}, async (harness) => {
    const { page, windowId } = await openPage(harness, 'Top layer', `${harness.urls.main}/modal-fullscreen.html`);
    // The Person can only click into fullscreen on a window in front.
    await focusWindow(harness, windowId);
    const dock = dockOn(page);
    await dock.button('Take over');
    if (!await overlayHook(page, 'agent-edge')) missingFeature('Agent field overlay');
    for (const [opener, shown] of [
      ['#open-dialog', "document.querySelector('dialog').matches(':modal')"],
      ['#enter-fullscreen', "document.fullscreenElement?.id === 'fullscreen'"],
    ]) {
      await dock.click('Take over');
      await page.click(await center(page, opener));
      await waitFor(() => page.evaluate(shown), Boolean, `${opener} should open`);
      await dock.click('Give back');
      await dock.button('Take over');
      await page.evaluate(`document.querySelector('dialog').close();
        document.fullscreenElement && document.exitFullscreen();`);
    }
  });
});
