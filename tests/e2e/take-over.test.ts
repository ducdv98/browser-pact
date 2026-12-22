import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createSpace, expectToolError, toolResult, waitFor } from './g1-tools.ts';
import { center, openPage } from './g2-tools.ts';
import { extensionWorker, focusWindow, spaces } from './g3-tools.ts';
import { withHarness } from './harness.ts';

import { dockOn } from './person.ts';

test('the Shield blocks page input and the Dock accepts only trusted actions', async () => {
  await withHarness({}, async (harness) => {
    const { callTool, person, urls } = harness;
    const { spaceId, tabId } = await createSpace(harness, 0, 'Control', urls.main);
    const tab = await person.connectTab(tabId);
    const dock = dockOn(tab);
    const readSpace = async () => toolResult<{ spaces: { spaceId: number; control: string; owner: string | null }[] }>(
      await callTool(0, 'spaces_list')).spaces.find((space) => space.spaceId === spaceId);
    const evaluate = () => callTool(0, 'browser_evaluate', { tabId, expression: 'document.title' });
    const pageButton = await tab.evaluate<{ x: number; y: number }>(`(() => {
      const box = document.querySelector('button').getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    })()`);
    const output = () => tab.evaluate("document.querySelector('output').value");
    const prepareInput = () => tab.evaluate(`(() => {
      let input = document.querySelector('input');
      if (!input) {
        input = document.createElement('input');
        document.body.append(input);
      }
      input.value = '';
      input.focus();
    })()`);
    const type = () => tab.keys({ key: 'a', code: 'KeyA', text: 'a' });
    const input = () => tab.evaluate("document.querySelector('input').value");

    const { nodeId } = await dock.button('Take over');
    const { object } = await tab.command<{ object: { objectId: string } }>('DOM.resolveNode', { nodeId });
    await tab.command('Runtime.callFunctionOn', {
      objectId: object.objectId, functionDeclaration: 'function () { this.click(); }',
    });
    assert.equal((await readSpace())?.control, 'AGENT_CONTROL');

    await prepareInput();
    await type();
    assert.equal(await input(), '');
    await tab.click(pageButton);
    assert.equal(await output(), '');

    const grip = await dock.find((node) => node.attributes?.includes('grip') === true);
    assert.ok(grip);
    const from = await dock.center(grip);
    await tab.drag(from, { x: 1, y: from.y });
    const tucked = () => dock.find((node) => node.localName === 'aside' && node.attributes?.includes('dock tucked') === true);
    assert.ok(await tucked(), 'Dragging to the left edge should tuck the Dock');
    await person.navigateTab(tabId, `${urls.main}?dock=persisted`);
    await waitFor(() => tab.evaluate('location.search'), (search) => search === '?dock=persisted',
      'The new document should commit');
    await waitFor(tucked, Boolean, 'The new document should restore the tucked Dock');
    await dock.click('Controls');

    await dock.click('Pause');
    await dock.button('Resume');
    assert.equal((await readSpace())?.control, 'AGENT_PAUSED');
    await tab.click(pageButton);
    assert.equal(await output(), '');

    // A paused Space holds browser commands in its queue until a Person action resolves them.
    const pending = evaluate();
    await dock.click('Stop');
    expectToolError(await pending, 'STOPPED');
    await waitFor(readSpace, (space) => space?.control === 'STOPPED' && space.owner === null,
      'Stop should clear ownership');
    expectToolError(await evaluate(), 'STOPPED');
  });
});

test('Take over rejects outstanding work and Give back returns control to the Owner', async () => {
  await withHarness({}, async (harness) => {
    const { callTool, person, urls } = harness;
    const { spaceId, tabId } = await createSpace(harness, 0, 'Give back', urls.main);
    const tab = await person.connectTab(tabId);
    const dock = dockOn(tab);
    const evalTool = (expression: string) => callTool(0, 'browser_evaluate', { tabId, expression });
    const inFlight = evalTool('new Promise(() => { window.evaluationStarted = true; })');
    await waitFor(() => tab.evaluate('window.evaluationStarted'), Boolean, 'The first Agent command should be running');
    const queued = evalTool('window.queuedCommandRan = true');

    await dock.click('Take over');
    expectToolError(await inFlight, 'USER_IN_CONTROL');
    expectToolError(await queued, 'USER_IN_CONTROL');
    expectToolError(await callTool(0, 'space_claim', { spaceId }), 'USER_IN_CONTROL');
    expectToolError(await callTool(0, 'space_release', { spaceId }), 'USER_IN_CONTROL');
    expectToolError(await evalTool('2 + 2'), 'USER_IN_CONTROL');
    assert.equal(await tab.evaluate('window.queuedCommandRan'), undefined);

    const point = await tab.evaluate<{ x: number; y: number }>(`(() => {
      const box = document.querySelector('button').getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    })()`);
    await dock.button('Give back');
    await tab.click(point);
    assert.equal(await tab.evaluate("document.querySelector('output').value"), 'trusted click');
    await tab.evaluate("document.querySelector('output').value = ''");

    await dock.click('Give back');
    const control = toolResult<{ inControl: boolean }>(await callTool(0, 'space_wait_for_control', { spaceId, timeoutMs: 1000 }));
    assert.equal(control.inControl, true);
    assert.equal(await evalTool('2 + 2'), 4);
    await dock.button('Take over');
    await tab.click(point);
    assert.equal(await tab.evaluate("document.querySelector('output').value"), '');
  });
});

test('the toolbar badge follows control and the shortcut acts on the focused Space', async () => {
  await withHarness({}, async (harness) => {
    const worker = await extensionWorker(harness);
    const badge = () => worker.evaluate<string>('chrome.action.getBadgeText({})');
    const shortcut = () => worker.evaluate("chrome.commands.onCommand.dispatch('toggle-control')");
    async function focus(id: number) {
      await focusWindow(harness, id);
      await waitFor(() => worker.evaluate<number>('chrome.windows.getAll().then(windows => windows.find(window => window.focused)?.id ?? -1)'),
        (focused) => focused === id, 'Chrome should focus the requested window');
    }
    assert.equal(await badge(), '');
    const first = await createSpace(harness, 0, 'First Space', harness.urls.main);
    const second = await createSpace(harness, 0, 'Second Space', harness.urls.main);
    await waitFor(badge, (text) => text === '2', 'The badge should count both driving Spaces');
    const controls = async () => (await spaces(harness)).map(({ spaceId, control, userReason }) => [spaceId, control, userReason]);
    const bothDriving = [[first.spaceId, 'AGENT_CONTROL', null], [second.spaceId, 'AGENT_CONTROL', null]];

    const ordinary = await worker.evaluate<chrome.windows.Window>('chrome.windows.create({ type: "normal", focused: true })');
    assert.ok(ordinary.id);
    await focus(ordinary.id);
    await shortcut();
    assert.deepEqual(await controls(), bothDriving);

    await focus(first.windowId);
    await shortcut();
    await waitFor(badge, (text) => text === '1', 'Take over should reduce the driving count');
    assert.deepEqual(await controls(), [[first.spaceId, 'USER_CONTROL', 'takeover'], [second.spaceId, 'AGENT_CONTROL', null]]);
    await shortcut();
    await waitFor(badge, (text) => text === '2', 'The shortcut should give control back');

    toolResult(await harness.callTool(0, 'space_handoff', { spaceId: first.spaceId, reason: 'Review the order' }));
    await waitFor(badge, (text) => text === '!', 'A hand-off should show the Needs you badge');
    await shortcut();
    await waitFor(badge, (text) => text === '2', 'Giving back a hand-off should restore the driving count');
    assert.deepEqual(await controls(), bothDriving);
  });
});

test('Take over in the middle of an action leaves no debugger behind', async () => {
  await withHarness({}, async (harness) => {
    const { page, call, tabId, windowId } = await openPage(harness, 'Interrupted action', `${harness.urls.main}/input.html`);
    const worker = await extensionWorker(harness);
    // Count what the extension itself holds; the test has its own connection to the tab.
    await worker.evaluate(`{
      globalThis.attached = true;
      globalThis.attachedAgain = 0;
      const attach = chrome.debugger.attach.bind(chrome.debugger);
      const detach = chrome.debugger.detach.bind(chrome.debugger);
      chrome.debugger.attach = async (target, version) => {
        await attach(target, version);
        if (target.tabId === ${tabId}) { globalThis.attached = true; globalThis.attachedAgain++; }
      };
      chrome.debugger.detach = async (target) => {
        await detach(target);
        if (target.tabId === ${tabId}) globalThis.attached = false;
      };
    }`);
    await focusWindow(harness, windowId);
    const typing = call('type', { target: '#editor', text: 'abcdefghijklmnopqrstuvwxyz'.repeat(4), slowly: true });
    await waitFor(() => page.evaluate<number>('observed.keys.length'), (count) => count > 6, 'The Agent should be typing');
    // The shortcut takes over without moving the focus off the field, as a click on the Dock would.
    await worker.evaluate(`chrome.tabs.get(${tabId}).then((tab) => chrome.commands.onCommand.dispatch('toggle-control', tab))`);
    expectToolError(await typing, 'USER_IN_CONTROL');
    await waitFor(() => worker.evaluate<boolean>('globalThis.attached'), (attached) => !attached, 'Take over should detach the debugger');
    await delay(500);
    assert.deepEqual(await worker.evaluate('[globalThis.attached, globalThis.attachedAgain]'), [false, 0]);
    await page.click(await center(page, '#human'));
    assert.equal(await page.evaluate("observed.mouse.filter(({ type, id }) => type === 'click' && id === 'human').length"), 1);
  });
});

test('a click on the Dock while the Agent types gives USER_IN_CONTROL', async () => {
  await withHarness({}, async (harness) => {
    const { page, call, windowId } = await openPage(harness, 'Dock click', `${harness.urls.main}/input.html`);
    await focusWindow(harness, windowId);
    const button = await dockOn(page).center(await dockOn(page).button('Take over'));
    const typing = call('type', { target: '#editor', text: 'abcdefghijklmnopqrstuvwxyz'.repeat(8), slowly: true });
    let done = false;
    void typing.finally(() => { done = true; });
    await waitFor(() => page.evaluate<number>('observed.keys.length'), (count) => count > 6, 'The Agent should be typing');
    // Chrome drops the Person's input between two steps, so press until one press and its release get through.
    for (let attempt = 0; attempt < 100 && !done; attempt++) {
      await page.pressMouse(button);
      await delay(40);
      await page.releaseMouse(button);
    }
    expectToolError(await typing, 'USER_IN_CONTROL');
  });
});
