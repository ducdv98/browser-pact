import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { expectToolError, toolResult, waitFor } from './g1-tools.ts';
import { buildDragPaths } from '../../shared/drag-paths.ts';
import { brokerError, brokerResult, center, openBrokerPage, openPage } from './g2-tools.ts';
import { extensionWorker, focusWindow } from './g3-tools.ts';
import { withHarness } from './harness.ts';
import { dockOn } from './person.ts';

const text = 'abcdefghijklmnopqrstuvwxyz'.repeat(3);
const away = { x: 300, y: 200 };

type Harness = Parameters<Parameters<typeof withHarness>[1]>[0];

async function openDockPage(harness: Harness, path = 'input.html') {
  const opened = await openPage(harness, 'Dock click', `${harness.urls.main}/${path}`);
  await focusWindow(harness, opened.windowId);
  const dock = dockOn(opened.page);
  const point = async (label: string) => dock.center(await dock.button(label));
  await dock.button('Take over');
  return { ...opened, dock, point, control: async () => (await opened.readSpace())?.control };
}

type Opened = Awaited<ReturnType<typeof openDockPage>>;

const slowly = (value = text) => ({ target: '#editor', text: value, slowly: true, clear: true });
const typed = ({ page }: Opened) => page.evaluate<number>('observed.keys.length');
const typing = (opened: Opened) => waitFor(() => typed(opened), (count) => count > 6, 'The Agent should be typing');
const editor = ({ page }: Opened) => page.evaluate<string>("document.querySelector('#editor').value");

/** The Person's Resume lets the Agent finish what it was typing. */
async function finishes(opened: Opened, action: Promise<unknown>, value: string) {
  await opened.page.clickOnce(await opened.point('Resume'));
  assert.equal(toolResult<{ value: string }>(await action).value, value);
  assert.equal(await opened.control(), 'AGENT_CONTROL');
}

/** Repeats one tool until the Person's control ends it. */
function keepDoing({ call }: Opened, tool: string, args: (round: number) => Record<string, unknown>) {
  let stopped = false;
  const errors: string[] = [];
  let running = true;
  const loop = (async () => {
    for (let round = 0; !stopped && round < 200; round++) {
      const result = await call(tool, args(round));
      if (typeof result === 'string' && /^[A-Z_]+: /.test(result)) { errors.push(result); break; }
    }
    running = false;
  })();
  return { errors, get running() { return running; }, async stop() { stopped = true; await loop; } };
}

/** Counts how often the worker closes Chrome's native gate. It stays open while a Person's mouse is on the Dock. */
async function countClosings(harness: Harness) {
  const worker = await extensionWorker(harness);
  await worker.evaluate(`{
    globalThis.closings = 0;
    const send = chrome.debugger.sendCommand.bind(chrome.debugger);
    chrome.debugger.sendCommand = (target, method, params) => {
      if (method === 'Input.setIgnoreInputEvents' && params.ignore) globalThis.closings++;
      return send(target, method, params);
    };
  }`);
  return () => worker.evaluate<number>('{ const count = closings; closings = 0; count; }');
}

test('one click works on each Dock button while the Agent types', async () => {
  await withHarness({}, async (harness) => {
    const opened = await openDockPage(harness);
    const { page, call, point, control } = opened;
    const worker = await extensionWorker(harness);
    const panels = () => worker.evaluate<number>(`chrome.runtime.getContexts({ contextTypes: ['SIDE_PANEL'] }).then(({ length }) => length)`);

    const action = call('type', slowly());
    await typing(opened);
    assert.ok(await typed(opened) < text.length, 'The Agent should still be typing');
    await page.clickOnce(await point('Side panel'));
    await waitFor(panels, (count) => count === 1, 'Side panel should open the panel');
    assert.equal(toolResult<{ value: string }>(await action).value, text, 'The Agent should go on typing');

    for (const [label, wanted, next] of [['Pause', 'AGENT_PAUSED', 'Resume'], ['Take over', 'USER_CONTROL', 'Give back'], ['Stop', 'STOPPED', '']]) {
      await page.moveMouse(away);
      await page.evaluate('observed.keys.length = 0');
      const running = call('type', slowly(text.repeat(3)));
      await typing(opened);
      await page.clickOnce(await point(label));
      await waitFor(control, (value) => value === wanted, `One click on ${label}`);
      if (label === 'Pause') await finishes(opened, running, text.repeat(3));
      else expectToolError(await running, wanted === 'STOPPED' ? 'STOPPED' : 'USER_IN_CONTROL');
      if (next === 'Give back') await page.clickOnce(await point(next));
    }
  });
});

for (const [name, path, tool, args] of [
  ['clicks', 'input.html', 'click', () => ({ target: '#agent' })],
  ['clicks like a hand', 'input.html', 'click', (round: number) => ({ target: round % 2 ? '#agent' : '#editor', humanlike: true })],
  ['drags', 'drag.html', 'drag', () => ({ from: '#pointer', to: '#drop' })],
  ['drags in a frame', 'drag.html?child=1', 'drag', () => ({ from: '#same-pointer', to: '#same-drop' })],
  ['scrolls', 'input.html', 'scroll', (round: number) => ({ dy: round % 2 ? -400 : 400 })],
] as const) {
  test(`one click works on the Dock while the Agent ${name}`, async () => {
    await withHarness({}, async (harness) => {
      const opened = await openDockPage(harness, path);
      const { page, point, control } = opened;
      if (tool === 'scroll') await page.evaluate("document.body.style.height = '9000px'");
      for (let time = 0; time < 5; time++) {
        const work = keepDoing(opened, tool, args);
        await delay(400 + time * 70);
        assert.ok(work.running, 'The Agent should be busy');
        await page.clickOnce(await point('Pause'));
        await waitFor(control, (value) => value === 'AGENT_PAUSED', `Click ${time + 1}`);
        // The page is as the Agent left it: an action that ended leaves no button held.
        await page.clickOnce(await point('Resume'));
        await work.stop();
        assert.ok(work.errors.every((error) => /^INPUT_INTERRUPTED/.test(error)), work.errors.join());
        await page.moveMouse(away);
      }
    });
  });
}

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

test('one click works on the Dock when the page is slow', async () => {
  await withHarness({}, async (harness) => {
    const opened = await openDockPage(harness);
    const { page, call, point, control } = opened;
    // Half of the time the page does nothing but its own work.
    await page.evaluate(`setInterval(() => { const end = performance.now() + 60; while (performance.now() < end); }, 120)`);
    for (let time = 0; time < 4; time++) {
      await page.evaluate('observed.keys.length = 0');
      const action = call('type', slowly(text.repeat(2)));
      await typing(opened);
      await page.clickOnce(await point('Pause'));
      await waitFor(control, (value) => value === 'AGENT_PAUSED', `Click ${time + 1}`);
      const before = await typed(opened);
      await page.clickOnce(await point('Resume'));
      await waitFor(() => typed(opened), (count) => count > before, 'The Agent should go on typing');
      await page.clickOnce(await point('Take over'));
      expectToolError(await action, 'USER_IN_CONTROL');
      await page.clickOnce(await point('Give back'));
      await waitFor(control, (value) => value === 'AGENT_CONTROL', 'Give back');
      await page.moveMouse(away);
    }
  });
});

test('one click works on the Dock after a frame of the page has loaded during the action', async () => {
  await withHarness({}, async (harness) => {
    const opened = await openDockPage(harness);
    const { page, call, point, control } = opened;
    for (let time = 0; time < 6; time++) {
      await page.evaluate('observed.keys.length = 0');
      const action = call('type', slowly(text.repeat(2)));
      await typing(opened);
      await page.evaluate(`new Promise((resolve) => {
        document.querySelector('#loaded')?.remove();
        const frame = document.createElement('iframe');
        frame.id = 'loaded';
        frame.src = 'input-next.html?${time}';
        frame.onload = resolve;
        document.body.append(frame);
      })`);
      await page.clickOnce(await point('Pause'));
      await waitFor(control, (value) => value === 'AGENT_PAUSED', `Click ${time + 1}`);
      await finishes(opened, action, text.repeat(2));
      await page.moveMouse(away);
    }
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

test('a press on the Dock during an action counts once, also when its release comes late, and not when it slides off', async () => {
  await withHarness({}, async (harness) => {
    const opened = await openDockPage(harness);
    const { page, call, dock, point, control } = opened;
    const button = await point('Pause');
    const press = async () => {
      await page.evaluate('observed.keys.length = 0');
      const action = call('type', slowly());
      await typing(opened);
      await page.approach(button);
      await page.pressMouse(button);
      return { action };
    };

    const slid = await press();
    void page.moveMouse({ x: button.x, y: button.y - 200 }, 1);
    await delay(600);
    await page.releaseMouse({ x: button.x, y: button.y - 200 });
    assert.equal(toolResult<{ value: string }>(await slid.action).value, text);
    assert.equal(await control(), 'AGENT_CONTROL');

    const held = await press();
    await waitFor(control, (value) => value === 'AGENT_PAUSED', 'A press without a release should pause the Agent');
    // The button is Resume now.
    await dock.button('Resume');
    await page.releaseMouse(button);
    await delay(500);
    assert.equal(await control(), 'AGENT_PAUSED');
    // The next click is a new one.
    await finishes(opened, held.action, text);
  });
});

test('one click works on the Dock right after a click on the page', async () => {
  await withHarness({}, async (harness) => {
    const opened = await openDockPage(harness);
    const { page, call, point, control } = opened;
    const human = await center(page, '#human');
    for (let time = 0; time < 5; time++) {
      await page.evaluate('observed.keys.length = observed.mouse.length = 0');
      const action = call('type', slowly(text.repeat(2)));
      await typing(opened);
      const button = await point('Pause');
      await page.click(human);
      await page.clickOnce(button);
      await waitFor(control, (value) => value === 'AGENT_PAUSED', `Click ${time + 1}`);
      await finishes(opened, action, text.repeat(2));
      assert.deepEqual(await page.evaluate("observed.mouse.filter(({ id }) => id === 'human')"), []);
      await page.moveMouse(away);
    }
  });
});

for (const pointer of ['nothing', 'hover', 'click'] as const) {
  test(`a mouse that rests on the Dock presses it without a new move after the Agent's ${pointer}`, async () => {
    await withHarness({}, async (harness) => {
      const opened = await openDockPage(harness);
      const { page, call, point, control } = opened;
      await page.moveMouse(away);
      toolResult(await call('click', { target: '#editor' }));
      for (let time = 0; time < 5; time++) {
        const button = await point('Pause');
        await page.approach(button);
        await delay(200);
        if (pointer !== 'nothing') toolResult(await call(pointer, { target: pointer === 'click' ? '#editor' : '#agent' }));
        await delay(200);
        await page.evaluate('observed.keys.length = 0');
        await page.evaluate("document.querySelector('#editor').value = ''");
        const action = call('type', { text, slowly: true });
        await typing(opened);
        void page.pressMouse(button);
        await delay(80);
        void page.releaseMouse(button);
        await waitFor(control, (value) => value === 'AGENT_PAUSED', `Press ${time + 1}`);
        await finishes(opened, action, text);
        await page.moveMouse(away);
      }
    });
  });
}

test("the Person's mouse is noticed on the Dock where the Agent's pointer was last", async () => {
  await withHarness({}, async (harness) => {
    const opened = await openDockPage(harness);
    const { page, call, point, control } = opened;
    const button = await point('Pause');
    const target = `${Math.round(button.x)},${Math.round(button.y)}`;
    toolResult(await call('hover', { target }));
    const [x, y] = target.split(',').map(Number);
    await page.approach({ x, y });
    await delay(200);
    await page.evaluate('observed.keys.length = 0');
    const action = call('type', slowly());
    await typing(opened);
    void page.pressMouse({ x, y });
    await delay(80);
    void page.releaseMouse({ x, y });
    await waitFor(control, (value) => value === 'AGENT_PAUSED', 'The press');
    await finishes(opened, action, text);
  });
});

test('one click works on a Dock over a modal dialog, and only the mouse on it holds the gate open', async () => {
  await withHarness({}, async (harness) => {
    const opened = await openDockPage(harness);
    const { page, call, point, control } = opened;
    await page.evaluate(`{
      const dialog = document.createElement('dialog');
      dialog.style = 'width: 90vw; height: 90vh; max-width: none; max-height: none; transform: translate(4px, 4px)';
      document.querySelector('#editor').replaceWith(dialog);
      dialog.innerHTML = '<input id="editor">';
      dialog.showModal();
    }`);
    const closings = await countClosings(harness);
    assert.equal(toolResult<{ value: string }>(await call('type', slowly('abcdefghij'))).value, 'abcdefghij');
    assert.ok(await closings() >= 20);
    await page.evaluate('observed.keys.length = 0');
    const action = call('type', slowly(text.repeat(2)));
    await typing(opened);
    await page.clickOnce(await point('Pause'));
    await waitFor(control, (value) => value === 'AGENT_PAUSED', 'One click on Pause');
    await finishes(opened, action, text.repeat(2));
  });
});

test('one click brings a tucked Dock back while the Agent types, and no key is lost', async () => {
  await withHarness({}, async (harness) => {
    const opened = await openDockPage(harness);
    const { page, call, dock, point } = opened;
    const grip = await dock.find(({ attributes }) => attributes?.includes('dock-grip') === true);
    assert.ok(grip);
    const from = await dock.center(grip);
    await page.drag(from, { x: 1, y: from.y });
    const tab = await waitFor(() => point('Controls').catch(() => null), Boolean, 'The Dock should be tucked');
    const action = call('type', slowly());
    await typing(opened);
    await page.clickOnce(tab!);
    await waitFor(() => point('Pause').catch(() => null), Boolean, 'The Dock should be back');
    assert.equal(toolResult<{ value: string }>(await action).value, text);
  });
});

test('a mouse on the Dock does not stop the Agent, and what the Person does there stays off the page', async () => {
  await withHarness({}, async (harness) => {
    const opened = await openDockPage(harness);
    const { page, call, point, control } = opened;
    const time = async (person: (done: () => boolean) => Promise<void>) => {
      await page.evaluate('observed.keys.length = observed.mouse.length = 0');
      const started = performance.now();
      let done = false;
      const action = call('type', slowly()).finally(() => { done = true; });
      await typing(opened);
      await page.evaluate('observed.mouse.length = 0');
      await person(() => done);
      assert.equal(toolResult<{ value: string }>(await action).value, text);
      assert.equal(await control(), 'AGENT_CONTROL');
      return performance.now() - started;
    };
    const button = await point('Take over');
    /** A hold would come in each pair. Other work of the machine that slows one half of a pair down does not. */
    const compare = async (what: string, person: (done: () => boolean) => Promise<void>) => {
      const pairs: string[] = [];
      for (let pair = 0; pair < 3; pair++) {
        const alone = await time(async () => undefined);
        const ms = await time(person);
        await page.releaseMouse(away);
        await page.moveMouse(away);
        if (ms < alone * 1.4 + 500) return;
        pairs.push(`${Math.round(ms)} ms, ${Math.round(alone)} ms alone`);
      }
      assert.fail(`${what}: ${pairs.join('; ')}`);
    };
    await compare('A mouse that rests on the Dock should not hold the Agent up', async () => { await page.approach(button); });
    await compare('A mouse that moves over the Dock should not hold the Agent up', async (done) => {
      for (let step = 0; !done(); step++) { void page.moveMouse({ x: button.x + step % 20, y: button.y }); await delay(12); }
    });

    // The page is not told of the mouse on the Dock either, and a wheel there does not scroll it.
    await page.evaluate(`{
      document.body.style.height = '9000px';
      window.seen = [];
      for (const type of ['pointermove', 'pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'wheel']) {
        addEventListener(type, (event) => { if (event.isTrusted && event.target.localName === 'browser-pact-overlay') seen.push(type); }, true);
      }
    }`);
    await time(async (done) => {
      await page.approach(button);
      await page.evaluate('seen.length = 0; scrollTo(0, 0)');
      for (let turn = 0; turn < 10 && !done(); turn++) {
        await page.moveMouse({ x: button.x + turn % 5, y: button.y });
        await page.command('Input.dispatchMouseEvent', { type: 'mouseWheel', ...button, deltaX: 0, deltaY: 200 });
        // Pressed on the button, released beside it.
        await page.pressMouse(button);
        await page.releaseMouse({ x: button.x, y: button.y - 200 });
      }
      assert.equal(done(), false, 'The Agent should still be typing');
      assert.deepEqual(await page.evaluate('[seen, scrollY]'), [[], 0]);
    });
    await page.evaluate("document.body.style.height = ''");

    // With the mouse on the Dock the gate stays open, and the Shield alone keeps the Person's input off the page.
    const human = await center(page, '#human');
    await time(async (done) => {
      await page.approach(button);
      // Chrome holds the page's own tasks back until it has painted after each press, and so also what the receipt asks.
      while (!done() && await editor(opened) !== text) {
        await page.keys({ key: '7', code: 'Digit7', text: '7', windowsVirtualKeyCode: 55 });
        await page.moveMouse(button);
        await page.click(human);
        await delay(10);
      }
    });
    assert.equal(await editor(opened), text);
    assert.deepEqual(await page.evaluate('observed.keys.filter(({ key }) => key === "7")'), []);
    assert.deepEqual(await page.evaluate('observed.mouse'), []);
  });
});

test('neither the page nor the Agent can hold the input gate open through the Dock', async () => {
  await withHarness({}, async (harness) => {
    const opened = await openDockPage(harness);
    const { page, call, point, control } = opened;
    const closings = await countClosings(harness);
    const button = await point('Take over');
    const keysClose = async (what: string) => {
      await closings();
      assert.equal(toolResult<{ value: string }>(await call('type', slowly('abcdefghij'))).value, 'abcdefghij');
      const count = await closings();
      assert.ok(count >= 20, `${what}: the gate should close for each of the 20 key events, it closed ${count} times`);
      assert.equal(await control(), 'AGENT_CONTROL');
    };
    await page.moveMouse(away);
    await keysClose('Nothing on the Dock');

    // The Person's mouse does hold it open, so the count can tell.
    await page.approach(button);
    await closings();
    toolResult(await call('type', { text: 'abcdefghij', slowly: true }));
    assert.ok(await closings() < 5, 'The gate should stay open for the mouse on the Dock');
    // Not while the Person types: their key could pass for the Agent's.
    await page.approach(button);
    const action = call('type', slowly('abcdefghij'));
    await closings();
    for (let time = 0; time < 3; time++) {
      await page.keys({ key: '7', code: 'Digit7', text: '7', windowsVirtualKeyCode: 55 });
      await delay(60);
    }
    assert.equal(toolResult<{ value: string }>(await action).value, 'abcdefghij');
    assert.ok(await closings() >= 5, 'The gate should close around the permits while the Person types');
    await page.moveMouse(away);

    await page.evaluate(`globalThis.fake = setInterval(() => {
      const host = document.querySelector('browser-pact-overlay');
      const init = { clientX: ${button.x}, clientY: ${button.y}, bubbles: true, composed: true, button: 0, buttons: 1, pointerType: 'mouse' };
      for (const target of [host, document.body, window].filter(Boolean)) {
        for (const type of ['pointermove', 'pointerdown']) target.dispatchEvent(new PointerEvent(type, init));
        target.dispatchEvent(new MouseEvent('mousedown', init));
      }
    }, 5)`);
    await keysClose('Events that the page made up');
    await page.evaluate('clearInterval(fake)');

    // An element of the page over the Dock takes the mouse from it, and the Dock gets back on top.
    await page.evaluate(`{
      const cover = document.createElement('div');
      cover.id = 'cover'; cover.popover = 'manual';
      cover.style = 'position: fixed; inset: auto 0 0 auto; width: 100%; height: 50%; margin: 0';
      document.body.append(cover); cover.showPopover();
    }`);
    await keysClose('An element of the page over the Dock');
    await page.evaluate("document.querySelector('#cover').remove()");

    // The Agent's own pointer goes onto the Dock, in the page and over a frame of another site.
    for (const frame of ['', `${harness.urls.main}/input-next.html`, `${harness.urls.localhost}/input-next.html`]) {
      if (frame) {
        await page.evaluate(`document.body.insertAdjacentHTML('beforeend', '<iframe src="${frame}" style="position: fixed; right: 0; bottom: 0; width: 500px; height: 300px"></iframe>')`);
        await harness.person.connectFrame(frame).catch(() => delay(500));
      }
      const target = `${Math.round(button.x)},${Math.round(button.y)}`;
      toolResult(await call('hover', { target }));
      await call('click', { target });
      assert.equal(await control(), 'AGENT_CONTROL', "The Agent's click should not press Take over");
      toolResult(await call('cdp', { method: 'Input.dispatchMouseEvent', params: { type: 'mouseMoved', x: button.x, y: button.y } }));
      const started = performance.now();
      await keysClose(`The Agent's pointer on the Dock${frame && ' over a frame'}`);
      assert.ok(performance.now() - started < 5_000);
    }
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

for (const site of ['main', 'localhost'] as const) {
  test(`the gate closes again when the mouse goes from the Dock to a frame during one long action (${site})`, async () => {
    await withHarness({}, async (harness) => {
      const frame = `${harness.urls[site]}/input-next.html?${site}`;
      const { page, tabId, batch } = await openBrokerPage(harness, `Leaves for ${site}`, `${harness.urls.main}/input.html`);
      const worker = await extensionWorker(harness);
      await focusWindow(harness, await worker.evaluate<number>(`chrome.tabs.get(${tabId}).then(({ windowId }) => windowId)`));
      const dock = dockOn(page);
      const button = await dock.center(await dock.button('Take over'));
      await page.evaluate(`new Promise((resolve) => {
        const frame = document.createElement('iframe');
        frame.src = ${JSON.stringify(frame)};
        frame.style = 'position: fixed; right: 0; bottom: 0; width: 600px; height: 400px; border: 0';
        frame.onload = resolve;
        document.body.append(frame);
      })`);
      const closings = await countClosings(harness);
      // The reply can take longer than the test's wire waits. The gate itself shows what happens.
      void batch(Array.from({ length: 1_000 }, () => ({ method: 'Input.dispatchMouseEvent' as const, params: { type: 'mouseMoved', x: 2, y: 2 } })), 60_000).catch(() => undefined);
      await waitFor(closings, (count) => count > 0, 'The action should be running');
      await page.approach(button);
      const during = async () => { await closings(); await delay(200); return closings(); };
      await waitFor(during, (count) => count === 0, 'The gate should stay open for the mouse on the Dock');
      // Chrome can merge a single move with the Agent's own, so the mouse moves on in the frame as a hand does.
      for (let step = 0; step < 10; step++) { void page.moveMouse({ x: button.x - step * 3, y: button.y - 200 }); await delay(12); }
      await waitFor(during, (count) => count > 2, `The gate should close again (${site})`);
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

test("the Agent's moves that a slow page handles late do not hide the mouse on the Dock", async () => {
  await withHarness({}, async (harness) => {
    const { page, tabId, batch } = await openBrokerPage(harness, 'Late moves', `${harness.urls.main}/input.html`);
    const worker = await extensionWorker(harness);
    await focusWindow(harness, await worker.evaluate<number>(`chrome.tabs.get(${tabId}).then(({ windowId }) => windowId)`));
    const dock = dockOn(page);
    const button = await dock.center(await dock.button('Pause'));
    await page.evaluate('setInterval(() => { const end = performance.now() + 40; while (performance.now() < end); }, 60)');
    const closings = await countClosings(harness);
    void batch(Array.from({ length: 1_000 }, (_, step) => (
      { method: 'Input.dispatchMouseEvent' as const, params: { type: 'mouseMoved', x: 2 + step % 50 * 6, y: 2 + step % 7 * 9 } })), 60_000).catch(() => undefined);
    await waitFor(closings, (count) => count > 0, 'The action should be running');
    await page.approach(button);
    // On such a page the mouse can stop before the overlay has seen it. Once seen, it must not be lost again.
    const moving = async () => { await closings(); void page.moveMouse({ x: button.x + 3, y: button.y }); void page.moveMouse(button); await delay(300); return closings(); };
    await waitFor(moving, (count) => count === 0, 'The mouse should be seen on the Dock');
    await delay(3_000);
    // The mouse rests, so one that is lost stays lost, and each step then closes the gate.
    const resting = async () => { await closings(); await delay(500); return closings(); };
    await waitFor(resting, (count) => count === 0, 'The gate should stay open for the mouse on the Dock');
    await page.pressMouse(button);
    await delay(80);
    await page.releaseMouse(button);
    await dock.button('Resume');
  });
});

test("a page that looks under the Agent's pointer on its own time finds its own elements", async () => {
  await withHarness({}, async (harness) => {
    const { page, batch } = await openBrokerPage(harness, 'Looks', `${harness.urls.main}/input.html`);
    await page.evaluate(`{
      document.body.innerHTML = '<div id=field style="position:fixed;inset:0"></div>';
      window.looks = {};
      window.last = 0;
      let at;
      // No look counts after the last move: between two actions the Shield covers the page.
      addEventListener('mousemove', ({ clientX: x, clientY: y }) => { last = x; at = x < 390 ? { x, y } : undefined; }, true);
      setInterval(() => {
        if (!at) return;
        const name = document.elementFromPoint(at.x, at.y)?.id || 'other';
        looks[name] = (looks[name] ?? 0) + 1;
      }, 7);
    }`);
    const mouse = (type: string, x: number, buttons = 0) => ({
      method: 'Input.dispatchMouseEvent' as const, delayMs: 30,
      params: { type, x, y: 100, buttons, ...(type === 'mouseMoved' ? {} : { button: 'left', clickCount: 1 }) },
    });
    const moves = (buttons = 0) => Array.from({ length: 30 }, (_, step) => mouse('mouseMoved', 100 + step * 10, buttons));
    for (const [what, steps] of [
      ['hover', moves()],
      ['click', [mouse('mouseMoved', 100), mouse('mousePressed', 100, 1), mouse('mouseReleased', 100), ...moves()]],
      ['drag', [mouse('mouseMoved', 100), mouse('mousePressed', 100, 1), ...moves(1), mouse('mouseReleased', 390)]],
    ] as const) {
      await page.evaluate('looks = {}; last = 0');
      // The reply can take longer than the test's wire waits.
      const action = batch([...steps], 20_000).catch(() => undefined);
      await waitFor(() => page.evaluate<number>('last'), (x) => x === 390, `${what}: the moves should arrive`);
      await action;
      const looks = await page.evaluate<Record<string, number>>('looks');
      assert.ok(looks.field > 10, `${what}: the page should have looked: ${JSON.stringify(looks)}`);
      assert.deepEqual(Object.keys(looks), ['field'], `${what}: ${JSON.stringify(looks)}`);
    }
  });
});

test("a list that a timer sorts finds its items during the Agent's drag", async () => {
  await withHarness({}, async (harness) => {
    const { page, call } = await openPage(harness, 'Sorts', `${harness.urls.main}/input.html`);
    await page.evaluate(`{
      window.reset = () => {
        document.body.innerHTML = '<ul style="margin:0;padding:0;position:absolute;left:20px;top:40px;width:200px;list-style:none">'
          + [1, 2, 3, 4, 5, 6].map((item) => '<li style="height:50px;border:1px solid">' + item + '</li>').join('') + '</ul>';
      };
      window.looks = 0;
      window.blocked = 0;
      let item, x, y;
      addEventListener('pointerdown', (event) => { item = event.target.closest('li'); ({ clientX: x, clientY: y } = event); if (item) { item.style.pointerEvents = 'none'; event.preventDefault(); } });
      addEventListener('pointermove', ({ clientX, clientY }) => { x = clientX; y = clientY; });
      addEventListener('pointerup', () => { item = undefined; });
      setInterval(() => {
        if (!item) return;
        const found = document.elementFromPoint(x, y);
        looks++;
        if (found?.localName === 'browser-pact-overlay') blocked++;
        const over = found?.closest('li');
        if (over && over !== item) over[over.compareDocumentPosition(item) & Node.DOCUMENT_POSITION_PRECEDING ? 'after' : 'before'](item);
      }, 50);
    }`);
    for (let time = 0; time < 10; time++) {
      await page.evaluate('reset()');
      toolResult(await call('drag', { from: '100,65', to: '100,325' }));
      // How far the item gets depends on how the timer falls. It moves only if the page finds the others.
      assert.notEqual(await page.evaluate('document.querySelector("ul").textContent'), '123456', `Drag ${time + 1}`);
    }
    assert.ok(await page.evaluate<number>('looks') > 20);
    assert.equal(await page.evaluate('blocked'), 0);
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
    const { page, tabId, batch } = await openBrokerPage(harness, 'Native drag', `${harness.urls.main}/drag.html`);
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
