import assert from 'node:assert/strict';
import { test } from 'node:test';
import { expectToolError, waitFor } from './g1-tools.ts';
import { brokerError, brokerResult, center, openBrokerPage, openPage } from './g2-tools.ts';
import { extensionWorker } from './g3-tools.ts';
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
    const clicked = [['mousedown', 0], ['mouseup', 0], ['click', 0]];
    for (const [name, type, before, tool, args, seen] of [
      ['a key taken before the permit', 'keyDown', old, 'press', { keys: 'a' }, typed],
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
    assert.equal(await page.evaluate('document.querySelector("#editor").value'), 'aa');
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
        if (globalThis.silent && message.type === 'gate-revoke') throw new Error('The frame is gone.');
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
  });
});
