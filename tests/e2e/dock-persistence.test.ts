// Closed-shadow hooks: dock, dock-grip, dock-tab (data-side=left|right on the visible tucked button).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toolResult, waitFor } from './g1-tools.ts';
import { openPage } from './g2-tools.ts';
import { focusWindow, inspectOverlay, overlayHook, overlayNode } from './g3-tools.ts';
import { withHarness } from './harness.ts';
import { dockOn } from './person.ts';
import { missingFeature } from './placeholder.ts';

test('the Dock keeps its position across reload and navigation, clamps on resize and stays open for a hand-off', async () => {
  await withHarness({}, async (harness) => {
    const url = `${harness.urls.main}/small-viewport.html`;
    const { tabId, windowId, spaceId, page } = await openPage(harness, 'Movable Dock', url);
    const dock = dockOn(page);
    await dock.button('Take over');
    if (!await overlayHook(page, 'dock-grip')) missingFeature('Dock position hooks');

    const position = async () => {
      const { nodeId } = await overlayNode(page, 'dock');
      return inspectOverlay<{ x: number; y: number; right: number; bottom: number }>(
        page, nodeId, 'function () { return this.getBoundingClientRect().toJSON(); }',
      );
    };
    const grip = async () => dock.center(await overlayNode(page, 'dock-grip'));
    const initial = await position();
    const start = await grip();
    const move = { x: Math.max(40, start.x - 140), y: Math.max(40, start.y - 130) };
    // A press brings a background window forward, where the display's own pointer would end the drag.
    await focusWindow(harness, windowId);
    await page.drag(start, move);
    const moved = await waitFor(position, (box) => Math.hypot(box.x - initial.x, box.y - initial.y) > 40, 'Dock should move');
    const near = (box: typeof moved) => Math.hypot(box.x - moved.x, box.y - moved.y) < 5;

    await page.evaluate('window.beforeDockReload = true');
    await page.command('Page.reload');
    await waitFor(() => page.evaluate('window.beforeDockReload'), (value) => value === undefined, 'Reload should replace the document');
    await waitFor(position, near, 'Reload should preserve Dock position');
    await harness.person.navigateTab(tabId, `${url}?next=1`);
    await waitFor(() => page.evaluate('location.search'), (value) => value === '?next=1', 'Navigation should commit');
    await waitFor(position, near, 'Navigation should preserve Dock position');

    await page.command('Emulation.setDeviceMetricsOverride', {
      width: 420, height: 280, deviceScaleFactor: 1, mobile: false,
    });
    await waitFor(position, (box) => box.x >= 0 && box.y >= 0 && box.right <= 421 && box.bottom <= 281,
      'A smaller viewport should keep the Dock on-screen');

    const visibleTab = async () => {
      const node = await overlayHook(page, 'dock-tab');
      return node ? inspectOverlay<string | null>(
        page, node.nodeId, 'function () { return this.checkVisibility() ? this.dataset.side : null; }',
      ) : null;
    };
    for (const [side, x] of [['left', 1], ['right', 418]] as const) {
      const from = await grip();
      await page.drag(from, { x, y: from.y });
      await waitFor(visibleTab, (value) => value === side, `Dock should tuck on the ${side}`);
      await page.click(await dock.center(await overlayNode(page, 'dock-tab')));
      await waitFor(visibleTab, (value) => value === null, 'Tucked tab should expand the Dock');
    }
    const from = await grip();
    await page.drag(from, { x: 1, y: from.y });
    await waitFor(visibleTab, (value) => value === 'left', 'Dock should be tucked before hand-off');
    toolResult(await harness.callTool(0, 'space_handoff', { spaceId, reason: 'Review the order' }));
    await dock.button('Give back');
    assert.equal(await visibleTab(), null);
    const handoffGrip = await grip();
    await page.drag(handoffGrip, { x: 1, y: handoffGrip.y });
    await dock.button('Give back');
    assert.equal(await visibleTab(), null);
  });
});
