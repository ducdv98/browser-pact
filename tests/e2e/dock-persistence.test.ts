// Closed-shadow hooks: dock, dock-grip, dock-tab (data-side=left|right on the visible tucked button).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toolResult, waitFor } from './g1-tools.ts';
import { openPage } from './g2-tools.ts';
import { extensionWorker, focusWindow, inspectOverlay, overlayHook, overlayNode, spaces } from './g3-tools.ts';
import { withHarness } from './harness.ts';
import { dockOn } from './person.ts';
import { missingFeature } from './placeholder.ts';

test('the Dock keeps its position across reload and navigation, clamps on resize and stays open for a hand-off', async () => {
  await withHarness({}, async (harness) => {
    const url = `${harness.urls.main}/small-viewport.html`;
    const { tabId, windowId, spaceId, page } = await openPage(harness, 'Movable Dock', url);
    // A press brings a background window forward, where the display's own pointer would end the drag. And a new window
    // behind another gets its last size late, so the Dock would no longer be where the test has seen it.
    await focusWindow(harness, windowId);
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

test("the Agent's keys and clicks never press a Dock button", async () => {
  await withHarness({}, async (harness) => {
    const { page, call, spaceId, windowId } = await openPage(harness, 'Agent keys', `${harness.urls.main}/input.html`);
    await focusWindow(harness, windowId);
    const dock = dockOn(page);
    await dock.button('Take over');
    const dockFocus = async () => {
      const { nodeId } = await overlayNode(page, 'dock');
      return inspectOverlay<string | null>(page, nodeId, 'function () { return this.getRootNode().activeElement?.textContent ?? null; }');
    };
    const control = async () => (await spaces(harness)).find((space) => space.spaceId === spaceId)?.control;
    const value = () => page.evaluate<string>("document.querySelector('#editor').value");

    // The Agent's own Tab goes past the Dock at the end of the page, forwards and backwards.
    toolResult(await call('click', { target: '#next', button: 'middle' }));
    await page.evaluate("document.querySelector('#next').focus()");
    for (const keys of ['Tab', 'Tab', 'Shift+Tab', 'Shift+Tab']) {
      toolResult(await call('press', { keys }));
      assert.equal(await dockFocus(), null, `${keys} should not focus the Dock`);
    }

    toolResult(await call('click', { target: '#editor' }));
    for (const [tool, args, wanted] of [
      ['press', { keys: 'x' }, 'x'], ['press', { keys: 'Space' }, 'x '], ['type', { text: 'yz' }, 'x yz'], ['press', { keys: 'Enter' }, 'x yz'],
    ] as const) {
      // The Person leaves the focus on Take over.
      await page.keys({ key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
      await waitFor(dockFocus, (label) => label === 'Take over', 'Tab should lead to the Dock');
      toolResult(await call(tool, args));
      assert.equal(await control(), 'AGENT_CONTROL', `${tool} should not press Take over`);
      assert.equal(await value(), wanted);
      assert.equal(await dockFocus(), null);
    }
    assert.equal(await page.evaluate('observed.submissions'), 1, "The Agent's Enter should reach its field");

    // The Agent's Enter follows a link in a drawing, which is no HTML element.
    await page.evaluate(`document.body.insertAdjacentHTML('beforeend', '<svg width="90" height="20"><a href="#followed"><text y="15">Link</text></a></svg>');
      document.querySelector('svg a').focus()`);
    await page.keys({ key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    await waitFor(dockFocus, (label) => label === 'Take over', 'Tab should lead to the Dock');
    toolResult(await call('press', { keys: 'Enter' }));
    assert.equal(await page.evaluate('location.hash'), '#followed');
    toolResult(await call('click', { target: '#editor' }));

    // The Person gives the page back from the keyboard, so the focus is still on the Dock.
    await page.keys({ key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    for (const [label, next] of [['Take over', 'Give back'], ['Give back', 'Take over']]) {
      await waitFor(dockFocus, (found) => found === label, `The focus should be on ${label}`);
      await page.keys({ key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
      await dock.button(next);
    }
    await waitFor(dockFocus, (found) => found === 'Take over', 'The focus should stay on the Dock');
    toolResult(await call('press', { keys: 'Enter' }));
    assert.equal(await control(), 'AGENT_CONTROL');
    assert.equal(await page.evaluate('observed.submissions'), 2);

    // The Agent clicks where the Dock covers the page, and then where it covers a frame.
    const { x, y } = await dock.center(await dock.button('Take over'));
    const worker = await extensionWorker(harness);
    await worker.evaluate(`{
      globalThis.presses = [];
      const send = chrome.debugger.sendCommand.bind(chrome.debugger);
      chrome.debugger.sendCommand = async (target, method, params) => {
        const result = await send(target, method, params);
        if (params?.type === 'mousePressed') presses.push([params.x, params.y]);
        return result;
      };
    }`);
    const clickDock = async () => {
      await worker.evaluate('void (presses.length = 0)');
      await call('click', { target: `${Math.round(x)},${Math.round(y)}` });
      assert.deepEqual(await worker.evaluate('presses'), [[Math.round(x), Math.round(y)]], 'The Agent should have pressed there');
      assert.equal(await control(), 'AGENT_CONTROL', "The Agent's click should not press Take over");
    };
    await clickDock();
    await page.evaluate(`document.body.insertAdjacentHTML('beforeend',
      '<iframe src="${harness.urls.main}/input-next.html" style="position: fixed; right: 0; bottom: 0"></iframe>')`);
    await waitFor(() => page.evaluate(`document.elementsFromPoint(${x}, ${y}).some(({ localName }) => localName === 'iframe')`),
      Boolean, 'The frame should lie under the Dock');
    await clickDock();
    const touch = async (type: string, touchPoints: object[]) => {
      toolResult(await call('cdp', { method: 'Input.dispatchTouchEvent', params: { type, touchPoints } }));
    };
    for (const personPresses of [false, true]) {
      await touch('touchStart', [{ x, y }]);
      if (personPresses) {
        // A Person's own press in between must not free the Agent's.
        await page.pressMouse({ x: 5, y: 5 });
        await page.releaseMouse({ x: 5, y: 5 });
      }
      await touch('touchEnd', []);
      assert.equal(await control(), 'AGENT_CONTROL', `The Agent's tap should not press Take over (Person presses: ${personPresses})`);
    }
    // The Person's own click still does.
    await dock.click('Take over');
    await dock.button('Give back');
  });
});

test('the Person reaches and uses the Dock by keyboard while the Agent drives', async () => {
  await withHarness({}, async (harness) => {
    const frame = `${harness.urls.localhost}/input.html`;
    const { page, call, windowId, spaceId } = await openPage(harness, 'Keyboard Dock', `${harness.urls.main}/input.html`);
    await focusWindow(harness, windowId);
    const dock = dockOn(page);
    await dock.button('Take over');
    const focused = async () => {
      const { nodeId } = await overlayNode(page, 'dock');
      return inspectOverlay<string | null>(page, nodeId, `function () {
        const active = this.getRootNode().activeElement;
        return active?.matches(':focus-visible') ? active.textContent : null;
      }`);
    };
    const focusIs = (label: string | null) => waitFor(focused, (value) => value === label, `The Dock's focus should be on ${label}`);
    const keys = {
      Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
      BackTab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 8 },
      Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
      Space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
    };
    const press = async (key: keyof typeof keys, label: string | null) => {
      await page.keys(keys[key]);
      await focusIs(label);
    };
    const pageKeys = () => page.evaluate<number>('observed.keys.length');
    const activeId = () => page.evaluate<string>('document.activeElement.id');
    const control = async () => (await spaces(harness)).find((space) => space.spaceId === spaceId)?.control;
    toolResult(await call('click', { target: '#editor' }));

    for (const label of ['Take over', 'Pause', 'Stop', 'Side panel', null]) await press('Tab', label);
    assert.equal(await activeId(), 'editor', 'Tab past the last button should return to the page');
    await press('BackTab', 'Side panel');
    // The Agent's next key still belongs to its field.
    toolResult(await call('press', { keys: 'a' }));
    assert.equal(await page.evaluate("document.querySelector('#editor').value"), 'a');
    assert.equal(await focused(), null);
    const agentKeys = await pageKeys();

    await press('Tab', 'Take over');
    await press('Tab', 'Pause');
    await press('Enter', 'Resume');
    assert.equal(await control(), 'AGENT_PAUSED');
    await press('Space', 'Take over');
    assert.equal(await control(), 'AGENT_CONTROL');
    await press('Enter', 'Give back');
    assert.equal(await control(), 'USER_CONTROL');
    await press('Enter', 'Take over');
    assert.equal(await control(), 'AGENT_CONTROL');
    assert.equal(await pageKeys(), agentKeys, 'The page should not see keys meant for the Dock');

    const grip = await dock.center(await overlayNode(page, 'dock-grip'));
    await page.drag(grip, { x: 1, y: grip.y });
    await focusIs('Controls');
    await press('BackTab', null);
    await press('Tab', 'Controls');
    await press('Enter', 'Take over');

    // The Agent's field can be in a shadow root, and the Dock can hide or change while it has the focus.
    await page.evaluate(`document.body.insertAdjacentHTML('beforeend', '<div id="host"></div>');
      document.querySelector('#host').attachShadow({ mode: 'open' }).innerHTML = '<input>';`);
    const shadowInput = "document.querySelector('#host').shadowRoot.querySelector('input')";
    await page.evaluate(`${shadowInput}.focus()`);
    await waitFor(focused, (value) => value === null, 'The page should have the focus');
    await press('Tab', 'Take over');
    toolResult(await call('press', { keys: 'c' }));
    assert.equal(await page.evaluate(`${shadowInput}.value`), 'c');
    await press('Tab', 'Take over');
    const { recordId } = toolResult<{ recordId: string }>(await call('record', { action: 'start' }));
    await focusIs(null);
    toolResult(await call('press', { keys: 'd' }));
    assert.equal(await page.evaluate(`${shadowInput}.value`), 'cd');
    toolResult(await call('record', { action: 'stop', recordId }));

    const back = await dock.center(await overlayNode(page, 'dock-grip'));
    await page.drag(back, { x: 1, y: back.y });
    await press('Tab', 'Controls');
    toolResult(await harness.callTool(0, 'space_handoff', { spaceId, reason: 'Review the order' }));
    await focusIs('Give back');
    // After the hand-off the Dock goes back to its edge.
    await press('Enter', 'Controls');
    await press('Enter', 'Take over');

    // Focus inside a cross-site frame, which has no Dock of its own.
    await page.evaluate(`document.body.insertAdjacentHTML('beforeend', '<iframe src="${frame}" width="400" height="300"></iframe>')`);
    const child = await waitFor(() => harness.person.connectFrame(frame).catch(() => undefined), Boolean, 'The frame should load');
    assert.ok(child);
    await waitFor(() => child.evaluate('Boolean(window.observed)'), Boolean, 'The frame document should load');
    await waitFor(async () => {
      await child.evaluate("document.querySelector('#editor').focus()");
      return page.evaluate('document.activeElement.localName');
    }, (name) => name === 'iframe', 'The frame should have the focus');
    // The frame's shield comes a moment after its document. Until then a key goes to the frame and Tab does not lead to the Dock.
    await waitFor(async () => {
      const before = await child.evaluate<number>('observed.keys.length');
      await child.keys({ key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16 });
      return await child.evaluate<number>('observed.keys.length') === before;
    }, Boolean, 'The frame should have its shield');
    await child.keys(keys.Tab);
    await focusIs('Take over');
    toolResult(await call('press', { keys: 'b' }));
    assert.equal(await child.evaluate("document.querySelector('#editor').value"), 'b');
  });
});
