import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toolResult, waitFor } from './g1-tools.ts';
import { openPage } from './g2-tools.ts';
import { inspectOverlay, overlayNode } from './g3-tools.ts';
import { withHarness } from './harness.ts';
import { dockOn } from './person.ts';

test('the Dock follows modal opening order across light DOM and closed shadow roots', async () => {
  await withHarness({}, async (harness) => {
    const { page } = await openPage(harness, 'Stacked dialogs', `${harness.urls.main}/index.html`);
    const dock = dockOn(page);
    await dock.click('Take over');
    await page.evaluate(`(() => {
      const earlier = document.createElement('section');
      const shadow = earlier.attachShadow({ mode: 'closed' });
      const top = document.createElement('dialog');
      top.id = 'top';
      shadow.append(top);
      const bottom = document.createElement('dialog');
      bottom.id = 'bottom';
      document.body.append(earlier, bottom);
      bottom.showModal();
      top.showModal();
      window.closeTop = () => top.close();
    })()`);
    const parent = async () => {
      const node = await overlayNode(page, 'dock');
      return inspectOverlay<string>(page, node.nodeId, 'function () { return this.getRootNode().host.parentElement.id; }');
    };
    await waitFor(parent, (id) => id === 'top', 'The last opened dialog should host the Dock');
    await dock.click('Give back');
    await page.evaluate('window.closeTop()');
    await waitFor(parent, (id) => id === 'bottom', 'Closing the top dialog should restore the Dock below it');
    await dock.click('Take over');
  });
});

test('first keyboard-only input shows Typing and Agent input leaves the Dock in place', async () => {
  await withHarness({}, async (harness) => {
    const { page, call } = await openPage(harness, 'Keyboard and Dock', `${harness.urls.main}/index.html`);
    await page.evaluate(`(() => {
      const input = document.createElement('input');
      document.body.prepend(input);
      input.focus();
    })()`);
    toolResult(await call('type', { text: 'Hello' }));
    const label = await overlayNode(page, 'agent-label');
    assert.equal(await inspectOverlay(page, label.nodeId, 'function () { return this.checkVisibility() && this.textContent; }'), 'Typing');

    const dock = dockOn(page);
    const grip = await dock.center(await overlayNode(page, 'dock-grip'));
    const drag = await call('drag', { from: `${grip.x},${grip.y}`, to: `${grip.x - 100},${grip.y - 100}` });
    if (typeof drag === 'string') assert.match(drag, /^INPUT_(BLOCKED|INTERRUPTED):/);
    else toolResult(drag);
    assert.deepEqual(await dock.center(await overlayNode(page, 'dock-grip')), grip);
    await dock.click('Take over');
  });
});
