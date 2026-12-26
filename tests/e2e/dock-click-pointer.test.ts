import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { buildDragPaths } from '../../shared/drag-paths.ts';
import { away, countClosings, keepDoing, openDockPage, testsInOneBrowser } from './dock-tools.ts';
import { expectToolError, toolResult, waitFor } from './g1-tools.ts';
import { brokerError, brokerResult, center, openBrokerPage } from './g2-tools.ts';
import { extensionWorker, focusWindow, windows } from './g3-tools.ts';
import { withHarness } from './harness.ts';
import { dockOn } from './person.ts';

testsInOneBrowser('one click works on the Dock while the Agent uses its pointer', ([
  ['clicks', 'input.html', 'click', () => ({ target: '#agent' })],
  ['clicks like a hand', 'input.html', 'click', (round: number) => ({ target: round % 2 ? '#agent' : '#editor', humanlike: true })],
  ['drags', 'drag.html', 'drag', () => ({ from: '#pointer', to: '#drop' })],
  ['drags in a frame', 'drag.html?child=1', 'drag', () => ({ from: '#same-pointer', to: '#same-drop' })],
  ['scrolls', 'input.html', 'scroll', (round: number) => ({ dy: round % 2 ? -400 : 400 })],
] as const).map(([name, path, tool, args]) => [`one click works on the Dock while the Agent ${name}`, async (harness, t) => {
  const opened = await openDockPage(harness, path);
  const { page, point, control } = opened;
  if (tool === 'scroll') await page.evaluate("document.body.style.height = '9000px'");
  for (let time = 0; time < 5; time++) {
    const work = keepDoing(opened, tool, args);
    await delay(400 + time * 70);
    assert.ok(work.running, 'The Agent should be busy');
    const button = await point('Pause');
    await page.clickOnce(button);
    try {
      await waitFor(control, (value) => value === 'AGENT_PAUSED', `Click ${time + 1}`);
    } catch (error) {
      // A lost click was seen once on a hosted machine (ticket 01), and nothing told why.
      t.diagnostic(JSON.stringify({
        button, now: await point('Pause').catch(String), working: work.running, errors: work.errors,
        page: await page.evaluate('[document.hasFocus(), document.visibilityState, innerWidth, innerHeight]').catch(String),
        windows: (await windows(harness)).map(({ id, focused, state }) => ({ id, focused, state })), own: opened.windowId,
      }));
      throw error;
    }
    // The page is as the Agent left it: an action that ended leaves no button held.
    await page.clickOnce(await point('Resume'));
    await work.stop();
    assert.ok(work.errors.every((error) => /^INPUT_INTERRUPTED/.test(error)), work.errors.join());
    await page.moveMouse(away);
  }
}]));

test('a native drag waits for the click of a mouse that has just come to the Dock', async () => {
  await withHarness({}, async (harness) => {
    const opened = await openDockPage(harness, 'drag.html');
    const { page, call, point, control } = opened;
    for (let time = 0; time < 5; time++) {
      const button = await point('Pause');
      await page.approach(button);
      // Chrome takes no mouse input during such a drag, so the press would be lost in it.
      const action = call('drag', { from: '#native', to: '#drop' });
      await delay(100 + time * 80);
      await page.pressMouse(button);
      await delay(80);
      await page.releaseMouse(button);
      await waitFor(control, (value) => value === 'AGENT_PAUSED', `Click ${time + 1}`);
      await page.clickOnce(await point('Resume'));
      await action;
      await page.moveMouse(away);
    }
    // One that rests there does not stop the drags.
    await page.approach(await point('Pause'));
    await delay(1_000);
    toolResult(await call('drag', { from: '#native', to: '#drop' }));
  });
});

test("one click works on the Dock while the Agent holds its button in a frame, which gets the Person's release", async () => {
  await withHarness({}, async (harness) => {
    const { page, tabId, batch } = await openBrokerPage(harness, 'Lost release', `${harness.urls.main}/drag.html?child=1`);
    const worker = await extensionWorker(harness);
    await focusWindow(harness, await worker.evaluate<number>(`chrome.tabs.get(${tabId}).then(({ windowId }) => windowId)`));
    const dock = dockOn(page);
    const button = await dock.center(await dock.button('Pause'));
    const at = await page.evaluate<{ x: number; y: number }>(`(() => {
      const { x, y } = document.querySelector('iframe').getBoundingClientRect();
      return { x: x + 60, y: y + 60 };
    })()`);
    const mouse = (type: string, buttons: number, delayMs = 0) => ({
      method: 'Input.dispatchMouseEvent' as const, delayMs, params: { type, ...at, button: 'left' as const, buttons, clickCount: 1 },
    });
    const held = () => page.evaluate<number>("document.querySelector('iframe').contentWindow.agentPresses");
    await page.evaluate("{ const frame = document.querySelector('iframe').contentWindow; frame.agentPresses = 0; frame.addEventListener('mousedown', () => frame.agentPresses++, true); }");
    // A move after the Agent's press would end what Chrome does here.
    await page.approach(button);
    void batch([mouse('mouseMoved', 0), mouse('mousePressed', 1), { ...mouse('mouseMoved', 1, 5_000), drag: 'pointer' as const },
      { ...mouse('mouseReleased', 0), drag: 'pointer' as const }], 20_000).catch(() => undefined);
    await waitFor(held, (count) => count === 1, 'The Agent should hold its button');
    void page.pressMouse(button);
    await delay(80);
    void page.releaseMouse(button);
    await dock.button('Resume');
    await delay(1_000);
    await dock.button('Resume');
  });
});

for (const site of ['main', 'localhost'] as const) {
  test(`one click works on the Dock during one long drag in a frame (${site})`, async () => {
    await withHarness({}, async (harness) => {
      const cross = `${harness.urls[site]}/drag.html?name=cross`;
      const { page, tabId, batch } = await openBrokerPage(harness, 'Long drag',
        `${harness.urls.main}/drag.html?${new URLSearchParams({ child: '1', cross })}`);
      const worker = await extensionWorker(harness);
      await focusWindow(harness, await worker.evaluate<number>(`chrome.tabs.get(${tabId}).then(({ windowId }) => windowId)`));
      const dock = dockOn(page);
      await dock.button('Pause');
      const { x, y } = await page.evaluate<{ x: number; y: number }>(`(() => {
        const { x, y } = document.querySelector('#cross-drag').getBoundingClientRect();
        return { x: x + 60, y: y + 30 };
      })()`);
      const mouse = (type: string, at: number, more = {}) => ({
        method: 'Input.dispatchMouseEvent' as const, params: { type, x: x + at, y, button: 'left', buttons: 1, clickCount: 1, ...more },
      });
      const closings = await countClosings(harness);
      void batch([
        mouse('mouseMoved', 0, { button: 'none', buttons: 0 }), mouse('mousePressed', 0),
        ...Array.from({ length: 1_000 }, (_, step) => ({ ...mouse('mouseMoved', step % 40), drag: 'pointer' as const })),
        { ...mouse('mouseReleased', 0, { buttons: 0 }), drag: 'pointer' as const },
      ], 60_000).catch(() => undefined);
      await waitFor(closings, (count) => count > 0, 'The drag should be running');
      await delay(300);
      await page.clickOnce(await dock.center(await dock.button('Pause')));
      await dock.button('Resume');
    });
  });
}

test('one click works on the Dock when the page stands still while the mouse is on its way', async () => {
  await withHarness({}, async (harness) => {
    const { page, tabId, batch } = await openBrokerPage(harness, 'Stands still', `${harness.urls.main}/input.html`);
    const worker = await extensionWorker(harness);
    await focusWindow(harness, await worker.evaluate<number>(`chrome.tabs.get(${tabId}).then(({ windowId }) => windowId)`));
    const dock = dockOn(page);
    const button = await dock.center(await dock.button('Take over'));
    const closings = await countClosings(harness);
    const mouse = (type: string, buttons: number) => ({
      method: 'Input.dispatchMouseEvent' as const, params: { type, x: 2, y: 2, button: 'left' as const, buttons, clickCount: 1 },
    });
    await page.evaluate("{ window.agentPresses = 0; addEventListener('mousedown', () => agentPresses++, true); }");
    // With its button held, the Agent does not ask the page where a move goes. So the page does not hold it up.
    void batch([mouse('mouseMoved', 0), mouse('mousePressed', 1),
      ...Array.from({ length: 1_000 }, () => ({ ...mouse('mouseMoved', 1), drag: 'pointer' as const })),
      { ...mouse('mouseReleased', 0), drag: 'pointer' as const }], 60_000).catch(() => undefined);
    await waitFor(() => page.evaluate<number>('agentPresses'), (count) => count === 1, 'The Agent should hold its button');
    let step = 0;
    const wander = async () => {
      await closings();
      for (let move = 0; move < 5; move++) { void page.moveMouse({ x: away.x + step++, y: away.y }); await delay(12); }
      return closings();
    };
    await waitFor(wander, (count) => count === 0, 'The gate should follow the mouse');
    void page.evaluate('{ const end = performance.now() + 400; while (performance.now() < end); }');
    for (let move = 1; move <= 10; move++) {
      void page.moveMouse({ x: away.x + (button.x - away.x) * move / 10, y: away.y + (button.y - away.y) * move / 10 });
      await delay(12);
    }
    await delay(150);
    void page.pressMouse(button);
    await delay(80);
    void page.releaseMouse(button);
    await dock.button('Give back');
  });
});

test('one click works on the Dock when the mouse sets off between two steps and Chrome is slow to close the gate', async () => {
  await withHarness({}, async (harness) => {
    const { page, tabId, batch } = await openBrokerPage(harness, 'Sets off', `${harness.urls.main}/input.html`);
    const worker = await extensionWorker(harness);
    await focusWindow(harness, await worker.evaluate<number>(`chrome.tabs.get(${tabId}).then(({ windowId }) => windowId)`));
    const dock = dockOn(page);
    const button = await dock.center(await dock.button('Take over'));
    await page.moveMouse(away);
    // On a busy machine the answer to a closing took more than half a second.
    await worker.evaluate(`{
      let gaps = 0;
      let stepped = false;
      const opened = Promise.withResolvers();
      globalThis.thirdGap = opened.promise;
      const send = chrome.debugger.sendCommand.bind(chrome.debugger);
      chrome.debugger.sendCommand = async (target, method, params) => {
        const result = await send(target, method, params);
        if (method === 'Input.setIgnoreInputEvents') {
          if (params.ignore) await new Promise((resolve) => setTimeout(resolve, 600));
          // The gate also opens for each step. Only the opening after it is one between two steps.
          else if (stepped) { stepped = false; if (++gaps === 3) opened.resolve(true); }
        } else if (method === 'Input.dispatchMouseEvent') stepped = true;
        return result;
      };
    }`);
    void batch(Array.from({ length: 40 }, (_, index) => ({
      method: 'Input.dispatchMouseEvent' as const, params: { type: 'mouseMoved', x: 2 + index % 2, y: 2 }, delayMs: 300,
    })), 60_000).catch(() => undefined);
    await worker.evaluate('thirdGap');
    // Still on its way when the next step is due.
    for (let move = 1; move <= 20; move++) {
      void page.moveMouse({ x: away.x + (button.x - away.x) * move / 20, y: away.y + (button.y - away.y) * move / 20 });
      await delay(25);
    }
    await delay(150);
    void page.pressMouse(button);
    await delay(80);
    void page.releaseMouse(button);
    await dock.button('Give back');
  });
});

test("a Person at the Dock during a drag leaves the Agent's drag whole", async () => {
  await withHarness({}, async (harness) => {
    const opened = await openDockPage(harness, 'drag.html');
    const { page, call, point } = opened;
    const button = await point('Take over');
    const dropped = () => page.evaluate<number>('drags.length');
    for (const from of ['#pointer', '#native']) {
      for (let time = 0; time < 6; time++) {
        await page.moveMouse(away);
        const before = await dropped();
        const action = call('drag', { from, to: '#drop' });
        await delay(60 * time);
        await page.approach(button);
        const result = await action;
        // Either it dropped, or the Agent is told that it may not have.
        if (await dropped() === before) expectToolError(result, 'INPUT_INTERRUPTED');
        else toolResult(result);
        assert.ok(await dropped() <= before + 1);
      }
    }
  });
});

test('a native drag keeps its gate closed until the drop, and tells when the page did not get the drop', async () => {
  await withHarness({}, async (harness) => {
    const { page, tabId, batch: send } = await openBrokerPage(harness, 'Native drag', `${harness.urls.main}/drag.html`);
    // Chrome's own drag alone can take 2 s on a slow machine. How long an action may take is not what this test is about.
    const batch = (steps: Parameters<typeof send>[0]) => send(steps, 8_000, 11_500);
    const worker = await extensionWorker(harness);
    await focusWindow(harness, await worker.evaluate<number>(`chrome.tabs.get(${tabId}).then(({ windowId }) => windowId)`));
    const dock = dockOn(page);
    const button = await dock.center(await dock.button('Pause'));
    await worker.evaluate(`{
      globalThis.sent = [];
      globalThis.loseDrop = false;
      const send = chrome.debugger.sendCommand.bind(chrome.debugger);
      chrome.debugger.sendCommand = async (target, method, params) => {
        if (method === 'Input.setIgnoreInputEvents') sent.push(params.ignore ? 'closed' : 'open');
        else if (params?.type) sent.push(params.type);
        return send(target, method, params?.type === 'drop' && loseDrop ? { ...params, type: 'dragCancel' } : params);
      };
    }`);
    const { pointer, native: [enter, over, drop] } = buildDragPaths(await center(page, '#native'), await center(page, '#drop'));
    const dropped = () => page.evaluate<number>('drags.length');
    // Chrome gives the page no mouse input during its own drag, so an open gate could only spoil the drag.
    for (const [index, place] of [away, button].entries()) {
      await page.approach(place);
      await delay(1_100);
      await worker.evaluate('sent.length = 0');
      const action = batch([...pointer, enter, over, { ...drop, delayMs: 800 }]);
      await waitFor(() => worker.evaluate<string[]>('sent'), (sent) => sent.includes('dragOver'), 'The drag should be running');
      await delay(400);
      assert.equal((await worker.evaluate<string[]>('sent')).at(-1), 'closed');
      brokerResult(await action);
      assert.equal(await dropped(), index + 1);
    }

    await page.moveMouse(away);
    await delay(300);
    await worker.evaluate('loseDrop = true');
    brokerError(await batch([...pointer, enter, over, drop]), 'INPUT_INTERRUPTED');
    assert.equal(await dropped(), 2);
    // A target that never takes a drop is no interruption.
    await worker.evaluate('loseDrop = false');
    const nowhere = buildDragPaths(await center(page, '#native'), { x: 400, y: 400 });
    brokerResult(await batch([...nowhere.pointer, ...nowhere.native]));
    // Nor one that takes only another kind of drop.
    await page.evaluate(`{
      document.querySelector('#native').addEventListener('dragstart', (event) => { event.dataTransfer.effectAllowed = 'copy'; });
      document.querySelector('#drop').addEventListener('dragover', (event) => { event.dataTransfer.dropEffect = 'move'; });
    }`);
    brokerResult(await batch([...pointer, enter, over, drop]));
    assert.equal(await dropped(), 2);
  });
});

test('one click works on the Dock when the page has captured the mouse, and the page does not get it', async () => {
  await withHarness({}, async (harness) => {
    const opened = await openDockPage(harness, 'drag.html');
    const { page, point, control } = opened;
    await page.evaluate(`{
      window.personEvents = [];
      window.captures = 0;
      const slider = document.querySelector('#pointer');
      slider.addEventListener('pointerdown', (event) => slider.setPointerCapture(event.pointerId));
      slider.addEventListener('gotpointercapture', () => captures++);
      for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
        addEventListener(type, (event) => { if (event.isTrusted && event.clientY > innerHeight * 0.8 && event.target.localName !== 'browser-pact-overlay') personEvents.push(type); }, true);
      }
    }`);
    for (let time = 0; time < 5; time++) {
      const work = keepDoing(opened, 'drag', () => ({ from: '#pointer', to: '#drop' }));
      await delay(400 + time * 50);
      await waitFor(() => page.evaluate<number>('captures'), (count) => count > time, 'The page should capture the mouse for its drags');
      assert.ok(work.running, 'The Agent should be busy');
      await page.clickOnce(await point('Pause'));
      await waitFor(control, (value) => value === 'AGENT_PAUSED', `Click ${time + 1}`);
      await page.clickOnce(await point('Resume'));
      await work.stop();
      await page.moveMouse(away);
    }
    assert.deepEqual(await page.evaluate('personEvents'), []);
  });
});
