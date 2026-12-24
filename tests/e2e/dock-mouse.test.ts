import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { away, countClosings, finishes, openDockPage, pausedWhileTyping, shortText, slowly, testsInOneBrowser, text, typing } from './dock-tools.ts';
import { toolResult, waitFor } from './g1-tools.ts';
import { openBrokerPage, openPage } from './g2-tools.ts';
import { extensionWorker, focusWindow } from './g3-tools.ts';
import { withHarness } from './harness.ts';
import { dockOn } from './person.ts';

testsInOneBrowser('a mouse that rests on the Dock presses it without a new move', (['nothing', 'hover', 'click'] as const).map((pointer) => [
  `a mouse that rests on the Dock presses it without a new move after the Agent's ${pointer}`, async (harness) => {
    const opened = await openDockPage(harness);
    const { page, call, point } = opened;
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
      const action = call('type', { text: shortText, slowly: true });
      await typing(opened);
      void page.pressMouse(button);
      await delay(80);
      void page.releaseMouse(button);
      await pausedWhileTyping(opened, shortText, `Press ${time + 1}`);
      await finishes(opened, action, shortText);
      await page.moveMouse(away);
    }
  }]));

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
