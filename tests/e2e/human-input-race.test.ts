import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { expectToolError, waitFor } from './g1-tools.ts';
import { brokerError, brokerResult, center, openBrokerPage, openPage } from './g2-tools.ts';
import { extensionWorker, focusWindow } from './g3-tools.ts';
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

/** Runs `before` in the worker just before the Agent's next step of a type goes to Chrome, and `after` just after its answer. */
function aroundStep(worker: Awaited<ReturnType<typeof extensionWorker>>, tabId: number, type: string, code: { before?: string; after?: string }) {
  return worker.evaluate(`{
    globalThis.realSend ??= chrome.debugger.sendCommand.bind(chrome.debugger);
    let done = false;
    chrome.debugger.sendCommand = async (target, method, params) => {
      if (done || target.tabId !== ${tabId} || params?.type !== ${JSON.stringify(type)}) return realSend(target, method, params);
      done = true;
      ${code.before ?? ''}
      const result = await realSend(target, method, params);
      ${code.after ?? ''}
      return result;
    };
  }`);
}

test('a Person event that Chrome took before the permit, or of another kind, stays out of the page', async () => {
  await withHarness({}, async (harness) => {
    const { page, action, tabId } = await openPage(harness, 'Permit matching', `${harness.urls.main}/input.html`);
    const worker = await extensionWorker(harness);
    await page.evaluate(`{
      window.seen = [];
      for (const type of ['keydown', 'keyup', 'mousedown', 'mouseup', 'auxclick', 'click']) {
        addEventListener(type, (event) => seen.push([type, event.code ?? event.button]), true);
      }
      document.querySelector('#editor').focus();
    }`);
    const at = await center(page, '#agent');
    const person = (method: string, params: object) => `await realSend(target, 'Input.${method}', ${JSON.stringify(params)});`;
    const key = { key: 'a', code: 'KeyB' };
    const old = `{ const timestamp = Date.now() / 1000 - 5; await realSend(target, 'Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyB', text: 'a', timestamp }); }`;
    const typed = [['keydown', 'KeyA'], ['keyup', 'KeyA']];
    const select = `{ const key = { key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2, commands: ['selectAll'] };
      await realSend(target, 'Input.dispatchKeyEvent', { type: 'keyDown', ...key }); }`;
    const clicked = [['mousedown', 0], ['mouseup', 0], ['click', 0]];
    for (const [name, type, before, tool, args, seen] of [
      ['a key taken before the permit', 'keyDown', old, 'press', { keys: 'a' }, typed],
      ['the same key with Control', 'keyDown', select, 'press', { keys: 'a' }, typed],
      // Nobody can tell this key from the Agent's. The page gets one of the two, which is what the Agent asked for.
      ['the same key', 'keyDown', person('dispatchKeyEvent', { type: 'keyDown', ...key, text: 'a' }), 'press', { keys: 'a' }, [['keydown', 'KeyB'], ['keyup', 'KeyA']]],
      ['the release of the same key', 'keyDown', person('dispatchKeyEvent', { type: 'keyUp', ...key }), 'press', { keys: 'a' }, typed],
      ['a press of another button', 'mousePressed', person('dispatchMouseEvent', { type: 'mousePressed', ...at, button: 'right', buttons: 2, clickCount: 1 }),
        'click', { target: '#agent' }, clicked],
      ['a press while the Agent moves', 'mouseMoved', person('dispatchMouseEvent', { type: 'mousePressed', ...at, button: 'left', buttons: 1, clickCount: 1 })
        + person('dispatchMouseEvent', { type: 'mouseReleased', ...at, button: 'left', buttons: 0, clickCount: 1 }), 'click', { target: '#agent' }, clicked],
    ] as const) {
      await page.evaluate('seen.length = 0');
      await aroundStep(worker, tabId, type, { before });
      await action(tool, args);
      assert.deepEqual(await page.evaluate('seen'), seen, name);
    }
    assert.equal(await page.evaluate('document.querySelector("#editor").value'), 'aaaa');
  });
});

test('a click is unconfirmed when a Person button raced it and the page does not report back', async () => {
  await withHarness({}, async (harness) => {
    const { page, call, action, tabId } = await openPage(harness, 'Missing report', `${harness.urls.main}/input.html`);
    const worker = await extensionWorker(harness);
    const busy = `void realSend(target, 'Runtime.evaluate', {
      expression: '{ const end = performance.now() + 3600; while (performance.now() < end); }',
    }); await new Promise((resolve) => setTimeout(resolve, 50));`;
    const human = await center(page, '#human');
    const race = `await realSend(target, 'Input.dispatchMouseEvent', ${JSON.stringify({
      type: 'mouseReleased', ...human, button: 'left', buttons: 0, clickCount: 1,
    })});`;
    // A page that is only busy after the click got it.
    await aroundStep(worker, tabId, 'mouseReleased', { after: busy });
    await action('click', { target: '#agent' });
    assert.equal(await page.evaluate('document.querySelector("#status").value'), 'Agent target clicked');

    await aroundStep(worker, tabId, 'mouseReleased', { before: race, after: busy });
    const error = expectToolError(await call('click', { target: '#agent' }), 'INPUT_INTERRUPTED');
    assert.match(error, /the click could not be confirmed/);
    assert.match(error, /check.*page.*retry/i);
  });
});

test('a silent document of the press is noticed also when another document got the release', async () => {
  await withHarness({}, async (harness) => {
    const frame = `${harness.urls.localhost}/frame.html?name=silent-child`;
    const { page, batch, tabId } = await openBrokerPage(harness, 'Silent press',
      `${harness.urls.main}/waits.html?${new URLSearchParams({ frame })}`);
    const worker = await extensionWorker(harness);
    // The iframe cannot be asked for its report. A page that is only busy would outlast the wait of the test's wire.
    await worker.evaluate(`chrome.runtime.onConnect.addListener((port) => {
      if (port.sender?.tab?.id !== ${tabId} || !port.sender.frameId) return;
      const post = port.postMessage.bind(port);
      port.postMessage = (message) => {
        if (globalThis.silent && message.type === 'gate-revoke') {
          globalThis.unasked = (globalThis.unasked ?? 0) + 1;
          throw new Error('The frame is gone.');
        }
        post(message);
      };
    })`);
    const child = await harness.person.connectFrame(frame);
    await child.evaluate('window.old = true, setTimeout(() => location.reload())');
    await waitFor(() => child.evaluate("!window.old && document.readyState === 'complete' && !!document.querySelector('button')").catch(() => false),
      Boolean, 'The iframe should load again');
    await page.evaluate("window.released = 0, addEventListener('mouseup', () => { released += 1; }, true)");
    const box = await page.evaluate<{ x: number; y: number }>("(({ x, y }) => ({ x, y }))(document.querySelector('iframe').getBoundingClientRect())");
    const button = await center(child, 'button');
    const inside = { x: box.x + button.x, y: box.y + button.y };
    const mouse = (type: string, at: { x: number; y: number }, buttons: number) => (
      { method: 'Input.dispatchMouseEvent' as const, params: { type, ...at, button: 'left', buttons, clickCount: 1 } });
    brokerResult(await batch([{ method: 'Input.dispatchMouseEvent', params: { type: 'mouseMoved', x: 1, y: 1 } }]));
    // The Person lets go in the iframe. The Agent's release then goes to the page around it.
    await aroundStep(worker, tabId, 'mouseReleased', {
      before: `globalThis.silent = true; await realSend(target, 'Input.dispatchMouseEvent', ${JSON.stringify({
        type: 'mouseReleased', ...inside, button: 'left', buttons: 0, clickCount: 1,
      })});`,
    });
    const error = brokerError(await batch([
      mouse('mousePressed', inside, 1), mouse('mouseReleased', { x: inside.x, y: box.y - 20 }, 0),
    ]), 'INPUT_INTERRUPTED');
    assert.match(error.message, /the click could not be confirmed/);
    assert.equal(await page.evaluate('released'), 1, 'The page should have got the release');
    assert.ok(await worker.evaluate<number>('globalThis.unasked') > 0, 'The iframe should not have reported');
  });
});

test("a Person's mouse move that cuts a drag of the Agent is told, and one that does no harm is not", async () => {
  await withHarness({}, async (harness) => {
    const { page, call, tabId } = await openPage(harness, 'Cut drags', `${harness.urls.main}/input.html`);
    const worker = await extensionWorker(harness);
    const style = 'position: absolute; left: 50px; top: 50px; width: 200px';
    const box = `<div id="item" style="${style}; height: 40px; background: silver"></div>`;
    const capture = `item.onpointerdown = (event) => { if (prevents) event.preventDefault(); item.setPointerCapture(event.pointerId); };
      item.onpointerup = () => { ended = true; };`;
    // Chrome starts to follow the mouse with the press, so the first move after it is enough.
    const early = ['mousePressed', 'after'] as const;
    // A captured pointer that is lost right before the release keeps the element from getting it.
    const late = ['mouseReleased', 'before'] as const;
    const cases = [
      ['a captured pointer', box, `prevents = false; ${capture}`, [early, late], true],
      ['a captured pointer without mouse events', box, `prevents = true; ${capture}`, [early, late], true],
      ['a slider', `<input id="item" type="range" style="all: revert; ${style}">`, '', [early], true],
      ['a text field', `<input id="item" value="The quick brown fox jumps" style="all: revert; ${style}">`, '', [early], true],
      ['a selection', `<p id="item" style="${style}">The quick brown fox jumps over the lazy dog</p>`, '', [early], true],
      ['a page that follows the mouse itself', box, `item.onmousedown = (event) => {
        event.preventDefault();
        document.onmouseup = () => { ended = true; };
      };`, [early, late], false],
    ] as const;
    for (const inFrame of [false, true]) {
      if (inFrame) {
        await page.evaluate(`new Promise((resolve) => {
          document.body.innerHTML = '<iframe style="position: absolute; left: 0; top: 0; width: 600px; height: 300px; border: 0"></iframe>';
          const frame = document.querySelector('iframe');
          frame.onload = resolve;
          frame.src = '/input-next.html';
        })`);
      }
      const view = inFrame ? "document.querySelector('iframe').contentWindow" : 'window';
      for (const [name, html, script, moments, cut] of cases) {
        for (const moment of [undefined, ...moments]) {
          const what = `${name}, ${moment?.join(' ') ?? 'no move'}${inFrame ? ', in a frame' : ''}`;
          await page.evaluate(`${view}.eval(${JSON.stringify(`{
            document.body.innerHTML = ${JSON.stringify(html)};
            document.onmouseup = null;
            window.item = document.querySelector('#item');
            window.ended = false;
            window.prevents = false;
            ${script}
          }`)})`);
          const [step, when] = moment ?? ['none', 'before'];
          const move = "await new Promise((resolve) => setTimeout(resolve, 50)); await realSend(target, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: 30, y: 400, button: 'none', buttons: 0 });";
          await aroundStep(worker, tabId, step, { [when]: move });
          const result = await call('drag', { from: '150,62', to: '500,200' });
          if (moment && cut) assert.match(String(result), /^INPUT_INTERRUPTED: .*mouse moved.*check the page/i, `${what}: ${JSON.stringify(result)}`);
          else assert.ok(typeof result === 'object', `${what}: ${result}`);
          if (script) assert.equal(await page.evaluate(`${view}.ended`), !(moment && cut), what);
        }
      }
    }
  });
});

test('a press of the Agent that lands on the Dock, because the Dock moved, does not use it', async () => {
  await withHarness({}, async (harness) => {
    const { page, batch, tabId } = await openBrokerPage(harness, 'Moving Dock', `${harness.urls.main}/input.html`);
    const worker = await extensionWorker(harness);
    // Chrome lays out a page behind another window late or never, and this test counts the changes of its size.
    await focusWindow(harness, await worker.evaluate<number>(`chrome.tabs.get(${tabId}).then(({ windowId }) => windowId)`));
    const dock = dockOn(page);
    await dock.button('Take over');
    await page.evaluate(`new Promise((resolve) => {
      document.body.innerHTML = '<iframe style="position: fixed; inset: 0; width: 100%; height: 100%; border: 0"></iframe>';
      const frame = document.querySelector('iframe');
      frame.onload = resolve;
      frame.src = '/input-next.html';
    })`);
    const size = await page.evaluate<{ width: number; height: number }>('({ width: innerWidth, height: innerHeight - 150 })');
    const small = { ...size, deviceScaleFactor: 0, mobile: false };
    // Where the button is once the window has become smaller.
    await page.command('Emulation.setDeviceMetricsOverride', small);
    await waitFor(() => page.evaluate('innerHeight'), (height) => height === size.height, 'The page should become smaller');
    await delay(200);
    // The Dock follows with the page's next drawing, which can take its time.
    const at = await waitFor(async () => dock.center(await dock.button('Take over')), ({ y }) => y < size.height, 'The Dock should follow');
    await page.command('Emulation.clearDeviceMetricsOverride');
    await waitFor(() => page.evaluate('innerHeight'), (height) => height !== size.height, 'The page should be as before');
    await delay(200);
    await page.evaluate("window.onDock = 0, addEventListener('resize', () => { onDock++; })");
    await aroundStep(worker, tabId, 'mousePressed', {
      before: `await realSend(target, 'Emulation.setDeviceMetricsOverride', ${JSON.stringify(small)});
        await realSend(target, 'Runtime.evaluate', { awaitPromise: true, expression: 'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))' });`,
    });
    await page.evaluate(`window.got = []; for (const [name, view] of [['page', window], ['frame', document.querySelector('iframe').contentWindow]]) {
      for (const type of ['mousedown', 'mouseup', 'click']) view.addEventListener(type, () => got.push(name + ' ' + type), true);
    }`);
    const mouse = (type: string, buttons: number, button = 'left') => (
      { method: 'Input.dispatchMouseEvent' as const, params: { type, ...at, button, buttons, clickCount: 1 } });
    const reply = await batch([mouse('mouseMoved', 0, 'none'), mouse('mousePressed', 1), mouse('mouseReleased', 0)]);
    assert.equal(await page.evaluate('onDock'), 1, 'The Dock should have moved during the action');
    // No document got the click, and the Agent must not hear that it worked.
    assert.deepEqual(await page.evaluate('got'), []);
    assert.match(brokerError(reply, 'INPUT_INTERRUPTED').message, /did not arrive where it was aimed.*check the page/i);
    await dock.button('Take over');
    // The same place is the Person's again.
    await page.click(at);
    await dock.button('Give back');
  });
});
