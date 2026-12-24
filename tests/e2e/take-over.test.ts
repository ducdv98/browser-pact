import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createSpace, expectToolError, toolResult, waitFor } from './g1-tools.ts';
import { brokerError, brokerResult, center, openBrokerPage, openPage } from './g2-tools.ts';
import { extensionWorker, focusWindow, holdAnswer, spaces } from './g3-tools.ts';
import { withHarness } from './harness.ts';

import { dockOn } from './person.ts';
import { moveRealMouse } from './wayland-keyboard.ts';

/**
 * Stops the Agent in the middle of an action. The real mouse of the display is on the button too, as a Person has only
 * one: a report from another place in the middle of the click would say that they left the button.
 */
async function stop(page: Parameters<typeof dockOn>[0]) {
  const dock = dockOn(page);
  const { x, y } = await dock.center(await dock.button('Stop'));
  const corner = await page.evaluate<{ x: number; y: number }>('({ x: screenX + (outerWidth - innerWidth) / 2, y: screenY + outerHeight - innerHeight })');
  await moveRealMouse(corner.x + x, corner.y + y);
  await dock.click('Stop');
}

/** The shortcut, which takes over or gives back without a click on the page. */
const toggleControl = (worker: Awaited<ReturnType<typeof extensionWorker>>, tabId: number) => worker.evaluate(
  `chrome.tabs.get(${tabId}).then((tab) => chrome.commands.onCommand.dispatch('toggle-control', tab))`);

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
    await toggleControl(worker, tabId);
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
    await page.evaluate(`{
      window.dockFocused = false;
      addEventListener('focusin', ({ target }) => { dockFocused ||= target.localName === 'browser-pact-overlay'; }, true);
    }`);
    const button = await dockOn(page).center(await dockOn(page).button('Take over'));
    const typing = call('type', { target: '#editor', text: 'abcdefghijklmnopqrstuvwxyz'.repeat(8), slowly: true });
    await waitFor(() => page.evaluate<number>('observed.keys.length'), (count) => count > 6, 'The Agent should be typing');
    await page.clickOnce(button);
    expectToolError(await typing, 'USER_IN_CONTROL');
    assert.equal(await page.evaluate('window.dockFocused'), false, 'The Dock should not take the focus');
  });
});

test('cleanup after Take over does not open the input gate of the next action', async () => {
  await withHarness({}, async (harness) => {
    const frame = `${harness.urls.localhost}/frame.html?name=slow-child`;
    const { page, tabId, batch } = await openBrokerPage(harness, 'Next action',
      `${harness.urls.main}/waits.html?${new URLSearchParams({ frame })}`);
    const worker = await extensionWorker(harness);
    await worker.evaluate(`{
      globalThis.gate = [];
      globalThis.steps = 0;
      const send = chrome.debugger.sendCommand.bind(chrome.debugger);
      chrome.debugger.sendCommand = (target, method, params) => {
        if (method === 'Input.setIgnoreInputEvents') globalThis.gate.push(params.ignore);
        if (params?.type === 'mouseMoved') globalThis.steps++;
        return send(target, method, params);
      };
    }`);
    const moves = (point: { x: number; y: number }, count: number) => Array.from({ length: count }, () => (
      { method: 'Input.dispatchMouseEvent' as const, params: { type: 'mouseMoved', ...point } }));
    const child = await harness.person.connectFrame(frame);
    await focusWindow(harness, await worker.evaluate<number>(`chrome.tabs.get(${tabId}).then(({ windowId }) => windowId)`));
    const first = batch(moves(await center(page, 'iframe'), 400));
    await waitFor(() => worker.evaluate<number>('gate.length'), (count) => count > 10, 'The first action should be running');
    // A frame that does not answer keeps the cleanup of the first action waiting for a second.
    await child.evaluate('void setTimeout(() => { const end = Date.now() + 2500; while (Date.now() < end); })');
    await toggleControl(worker, tabId);
    assert.equal((await first).ok, false);
    await toggleControl(worker, tabId);
    await worker.evaluate('void (globalThis.gate = [], globalThis.steps = 0)');
    // The reply can take longer than the test's wire waits, so the gate itself shows when the action is done.
    void batch(moves({ x: 2, y: 2 }, 40)).catch(() => undefined);
    await waitFor(() => worker.evaluate<number>('steps'), (count) => count === 40, 'The next action should send its steps');
    let length = 0;
    await waitFor(async () => {
      const before = length;
      await delay(500);
      length = await worker.evaluate<number>('gate.length');
      return length === before;
    }, Boolean, 'The next action should finish');
    // Closed, then opened and closed for each of the 40 steps, and opened at the end. On this page the gate also opens
    // between some of the steps, at most every 100 ms. An opening by the first action would break the alternation.
    const gate = await worker.evaluate<boolean[]>('gate');
    assert.ok(gate.length >= 82, `${gate.length} changes`);
    assert.deepEqual(gate, Array.from({ length: gate.length }, (_, index) => index % 2 === 0));
    assert.equal(gate.at(-1), false);
  });
});

test('an action that ended does not hold up the next one', async () => {
  await withHarness({}, async (harness) => {
    const { tabId, batch } = await openBrokerPage(harness, 'Ended action', `${harness.urls.main}/input.html`);
    const worker = await extensionWorker(harness);
    await focusWindow(harness, await worker.evaluate<number>(`chrome.tabs.get(${tabId}).then(({ windowId }) => windowId)`));
    const move = { method: 'Input.dispatchMouseEvent' as const, params: { type: 'mouseMoved', x: 2, y: 2 } };
    const waiting = batch([move, { ...move, delayMs: 6_000 }]);
    await delay(300);
    await toggleControl(worker, tabId);
    brokerError(await waiting, 'USER_IN_CONTROL');
    await toggleControl(worker, tabId);
    // The test's wire waits 2 s for a reply.
    brokerResult(await batch([move]));
  });
});

test('an action whose input all arrived succeeds although Chrome never answers its cleanup', async () => {
  await withHarness({}, async (harness) => {
    const { page, action } = await openPage(harness, 'Slow cleanup', `${harness.urls.main}/input.html`);
    const worker = await extensionWorker(harness);
    await action('hover', { target: '#human' });
    // The move is answered shortly before the deadline of 10 s, and the queue ends the action 3 s after it.
    await worker.evaluate(`{
      const send = chrome.debugger.sendCommand.bind(chrome.debugger);
      let moved = false;
      chrome.debugger.sendCommand = async (target, method, params) => {
        const result = await send(target, method, params);
        if (moved && method === 'Input.setIgnoreInputEvents') return new Promise(() => {});
        if (params?.type === 'mouseMoved') {
          moved = true;
          await new Promise((resolve) => setTimeout(resolve, 9_000));
        }
        return result;
      };
    }`);
    await action('hover', { target: '#agent' });
    assert.equal(await page.evaluate("document.querySelector('#agent').matches(':hover')"), true);
  });
});

test('an action that Chrome held up before any input went out is safe to retry', async () => {
  await withHarness({}, async (harness) => {
    const { call } = await openPage(harness, 'Nothing sent', `${harness.urls.main}/input.html`);
    const worker = await extensionWorker(harness);
    await worker.evaluate(`{
      const send = chrome.debugger.sendCommand.bind(chrome.debugger);
      let lost = false;
      chrome.debugger.sendCommand = (target, method, params) => {
        if (lost || method !== 'Input.setIgnoreInputEvents') return send(target, method, params);
        lost = true;
        return new Promise(() => {});
      };
    }`);
    assert.match(expectToolError(await call('click', { target: '#human' }), 'TIMEOUT'), /safe to retry/i);
  });
});

test('typing that Chrome held up after the click on its field does not say that nothing was sent', async () => {
  await withHarness({}, async (harness) => {
    const { page, call } = await openPage(harness, 'Click sent', `${harness.urls.main}/input.html`);
    const worker = await extensionWorker(harness);
    await worker.evaluate(`{
      const send = chrome.debugger.sendCommand.bind(chrome.debugger);
      let phase = 'click';
      chrome.debugger.sendCommand = (target, method, params) => {
        if (phase === 'click' && params?.type === 'mouseReleased') phase = 'focus';
        // The check of the focus comes between the two bursts.
        else if (phase === 'focus' && method === 'Runtime.callFunctionOn') phase = 'text';
        else if (phase === 'text' && method === 'Input.setIgnoreInputEvents') { phase = 'lost'; return new Promise(() => {}); }
        return send(target, method, params);
      };
    }`);
    const error = expectToolError(await call('type', { target: '#editor', text: 'late' }), 'INPUT_INTERRUPTED');
    assert.match(error, /1 of 1 clicks, 0 of 1 texts.*check the page/i);
    assert.doesNotMatch(error, /safe to retry|nothing was dispatched/i);
    assert.equal(await page.evaluate("document.querySelector('#editor').value"), '');
  });
});

test('input that Chrome never answers does not hold up the next action', async () => {
  await withHarness({}, async (harness) => {
    const { page, call } = await openPage(harness, 'Lost answer', `${harness.urls.main}/input.html`);
    const worker = await extensionWorker(harness);
    await worker.evaluate(`{
      const send = chrome.debugger.sendCommand.bind(chrome.debugger);
      let lost = false;
      globalThis.buttons = [];
      chrome.debugger.sendCommand = (target, method, params) => {
        const sent = send(target, method, params);
        if (/^mouse(Pressed|Released)$/.test(params?.type)) buttons.push(params.type);
        if (lost || params?.type !== 'mousePressed') return sent;
        // Chrome takes the press, and only its answer is lost.
        lost = true;
        return new Promise(() => {});
      };
    }`);
    const first = await call('click', { target: '#human' });
    // TIMEOUT would promise the Agent that the page got nothing: the move and the press went out.
    assert.match(expectToolError(first, 'INPUT_INTERRUPTED'), /check the page.* Already sent to the page: 0 of 1 clicks \(1 begun, not finished\)\.$/i);
    // The cleanup goes on after the reply.
    await waitFor(() => worker.evaluate<string[]>('buttons'), (sent) => sent.join() === 'mousePressed,mouseReleased', 'The held button should be let go');
    toolResult(await call('click', { target: '#human' }));
    assert.equal(await page.evaluate("observed.mouse.filter(({ type, id }) => type === 'click' && id === 'human').length"), 1);
  });
});

test('an action that Stop or a closed tab ends after a press says how much input went out', async () => {
  await withHarness({}, async (harness) => {
    const mouse = (type: string, x: number, delayMs = 0) => (
      { method: 'Input.dispatchMouseEvent' as const, delayMs, params: { type, x, y: 2, button: 'left', buttons: 1, clickCount: 1 } });
    for (const end of ['close', 'stop']) {
      const { page, tabId, batch } = await openBrokerPage(harness, `Ends by ${end}`, `${harness.urls.main}/input.html?${end}`);
      await page.evaluate("window.released = 0, addEventListener('mouseup', () => { released++; }, true)");
      // The last step is far off, so the action is still running when it ends.
      const running = batch([mouse('mouseMoved', 2), mouse('mousePressed', 2), mouse('mouseReleased', 2), mouse('mouseMoved', 3, 20_000)], 30_000, 40_000);
      await waitFor(() => page.evaluate('released'), (count) => count === 1, 'The Agent should click');
      if (end === 'close') await harness.person.closeTab(tabId);
      else await stop(page);
      const reply = await running;
      assert.equal(reply.ok, false);
      if (reply.ok) continue;
      assert.match(reply.error.code, end === 'close' ? /^(TAB_CLOSED|SPACE_CLOSED)$/ : /^STOPPED$/);
      // The count is data here. The MCP server puts it into words, as the next test checks.
      assert.equal(reply.error.data?.dispatched, 3);
      assert.doesNotMatch(reply.error.message, /\d+ (?:of \d+ )?(?:input )?step/);
    }
  });
});

test('a tool whose connection is lost in the middle does not say that nothing was sent', { timeout: 60_000 }, async () => {
  await withHarness({}, async (harness) => {
    const { page, call } = await openPage(harness, 'Lost connection', `${harness.urls.main}/input.html`);
    await page.evaluate("document.querySelector('#editor').focus()");
    // The connection ends while Chrome has the fifth of 100 steps.
    const answer = await holdAnswer(await extensionWorker(harness), "method === 'Input.dispatchKeyEvent'", 5);
    const pressing = call('press', { keys: 'a', repeat: 50 });
    await answer.held();
    process.kill(harness.pids.broker, 'SIGKILL');
    const error = expectToolError(await pressing, 'EXTENSION_NOT_CONNECTED');
    assert.match(error, /More of the last input can have gone out\. Check the page/);
    assert.doesNotMatch(error, /No click, key or text/);
    assert.equal(await page.evaluate("document.querySelector('#editor').value"), 'aaa');
    await answer.goOn();
  });
});

test('a tool that a closed tab or Stop ends says once how much input went out', { timeout: 120_000 }, async () => {
  await withHarness({}, async (harness) => {
    const worker = await extensionWorker(harness);
    const text = 'the quick brown fox jumps over the lazy dog '.repeat(3).trim();
    const sent = async (reply: Promise<unknown>, code: RegExp) => {
      const error = String(await reply);
      assert.match(error.split(':')[0], code);
      assert.doesNotMatch(error, /input step/);
      return error.slice(error.indexOf('Already sent'));
    };
    const typing = await openPage(harness, 'Closed while typing', `${harness.urls.main}/input.html`);
    const typed = typing.call('type', { target: '#editor', text, slowly: true });
    await waitFor(() => typing.page.evaluate<string>("document.querySelector('#editor').value"), (value) => value.length > 4, 'The Agent should type');
    await harness.person.closeTab(typing.tabId);
    assert.match(await sent(typed, /^(TAB|SPACE)_CLOSED$/), new RegExp(`^Already sent to the page: 1 of 1 clicks, [1-9]\\d* of ${text.length} keys\\. Check the page`));

    for (const [tool, args, kind] of [
      ['click', { target: '#agent' }, 'clicks'], ['drag', { from: '#agent', to: 'h1' }, 'drags'],
    ] as const) {
      const { page, call } = await openPage(harness, `Stopped ${tool}`, `${harness.urls.main}/input.html`);
      const answer = await holdAnswer(worker, "params?.type === 'mousePressed'");
      const acting = call(tool, args);
      await answer.held();
      await stop(page);
      assert.match(await sent(acting, /^STOPPED$/), new RegExp(`^Already sent to the page: 0 of 1 ${kind} \\(1 begun, not finished\\)\\. Check the page`));
      await answer.goOn();
    }
  });
});
