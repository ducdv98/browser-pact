import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { buildDragPaths } from '../../shared/drag-paths.ts';
import { isNavigating } from './chrome-pipe.ts';
import { expectToolError, waitFor } from './g1-tools.ts';
import { brokerError, brokerResult, center, keyStep, openBrokerPage, openPage } from './g2-tools.ts';
import { extensionWorker } from './g3-tools.ts';
import { withHarness } from './harness.ts';
import { dockOn } from './person.ts';

test('a deadline with partial dispatch reports the exact count and prevents the remainder from typing', async () => {
  await withHarness({}, async (harness) => {
    const { page, batch } = await openBrokerPage(harness, 'Dispatch deadline', `${harness.urls.main}/input.html`);
    await page.evaluate('document.querySelector("#editor").focus()');

    const lateSteps = [keyStep('keyDown', 'b', 900), keyStep('keyUp', 'b')];
    const result = await batch([keyStep('keyDown', 'a'), keyStep('keyUp', 'a'), ...lateSteps], 500);
    const interrupted = brokerError(result, 'INPUT_INTERRUPTED');
    assert.equal(interrupted.data?.dispatched, 2);
    assert.match(interrupted.message, /check.*page/i);
    await delay(950);
    assert.equal(await page.evaluate('document.querySelector("#editor").value'), 'a');

    brokerResult(await batch([keyStep('keyDown', 'c'), keyStep('keyUp', 'c')]));
    assert.equal(await page.evaluate('document.querySelector("#editor").value'), 'ac');
  });
});

test('an expired deadline before the first dispatch is a retryable timeout and sends no input', async () => {
  await withHarness({}, async (harness) => {
    const { page, batch } = await openBrokerPage(harness, 'Undispatched deadline', `${harness.urls.main}/input.html`);
    await page.evaluate('document.querySelector("#editor").focus()');
    const error = brokerError(await batch([keyStep('keyDown', 'z', 700), keyStep('keyUp', 'z')], 200), 'TIMEOUT');
    assert.match(error.message, /retry/i);
    await delay(750);
    assert.deepEqual(await page.evaluate('[document.querySelector("#editor").value, observed.keys]'), ['', []]);
  });
});

/** Makes the step in `globalThis.late` late: a busy page handles it after its permit ended, a busy browser takes it after that. */
function makeStepsLate(worker: Awaited<ReturnType<typeof extensionWorker>>, tabId: number) {
  return worker.evaluate(`{
    const send = chrome.debugger.sendCommand.bind(chrome.debugger);
    chrome.debugger.sendCommand = async (target, method, params) => {
      const late = globalThis.late;
      if (target.tabId === ${tabId} && late?.step === (params?.type ?? method)
        && (late.buttons ?? params.buttons) === params.buttons) {
        globalThis.late = undefined;
        if (late.busy === 'page') {
          void send(target, 'Runtime.evaluate', {
            expression: '{ const end = performance.now() + 2000; while (performance.now() < end); }',
          });
        }
        await new Promise((resolve) => setTimeout(resolve, late.busy === 'page' ? 50 : 1600));
      }
      return send(target, method, params);
    };
  }`);
}

test('a step that a busy page or browser takes late reaches the page once, or the Agent hears that it did not', async () => {
  await withHarness({}, async (harness) => {
    const { page, action, call, tabId } = await openPage(harness, 'Late input', `${harness.urls.main}/input.html`);
    const worker = await extensionWorker(harness);
    await makeStepsLate(worker, tabId);
    const prepare = async (busy: string, step: string, buttons?: number) => {
      await page.evaluate(`{
        observed.keys.length = 0; observed.mouse.length = 0;
        document.querySelector("#editor").value = ""; document.querySelector("#editor").focus();
      }`);
      await worker.evaluate(`globalThis.late = ${JSON.stringify({ busy, step, buttons })}`);
    };
    const check = async (seen: string[], value: string, message: string) => {
      assert.equal(await worker.evaluate('globalThis.late === undefined'), true, `The step was never late: ${message}`);
      assert.deepEqual(await page.evaluate(`[
        [...observed.keys, ...observed.mouse].map(({ type }) => type), document.querySelector("#editor").value,
      ]`), [seen, value], message);
    };
    const click = ['mousedown', 'mouseup', 'click'];
    for (const [busy, step, tool, args, seen, value] of [
      ['page', 'keyDown', 'press', { keys: 'a' }, ['keydown', 'keyup'], 'a'],
      ['page', 'keyUp', 'press', { keys: 'a' }, ['keydown', 'keyup'], 'a'],
      ['page', 'mousePressed', 'click', { target: '#agent' }, click, ''],
      ['page', 'mouseReleased', 'click', { target: '#agent' }, click, ''],
      ['page', 'Input.insertText', 'type', { text: 'a' }, [], 'a'],
      ['browser', 'keyDown', 'press', { keys: 'a' }, ['keydown', 'keyup'], 'a'],
      ['browser', 'keyUp', 'press', { keys: 'a' }, ['keydown', 'keyup'], 'a'],
      ['browser', 'Input.insertText', 'type', { text: 'a' }, [], 'a'],
    ] as const) {
      await prepare(busy, step);
      await action(tool, args);
      await check([...seen], value, `${step} on a busy ${busy}`);
    }

    // Chrome already counts the button as pressed, so a mouse step is not sent again.
    await prepare('browser', 'mousePressed');
    expectToolError(await call('click', { target: '#agent' }), 'INPUT_INTERRUPTED');
    assert.ok(!(await page.evaluate<string[]>('observed.mouse.map(({ type }) => type)')).includes('mousedown'));
    await prepare('browser', 'mouseReleased');
    expectToolError(await call('drag', { from: '#agent', to: '#human' }), 'INPUT_INTERRUPTED');
    assert.ok(!(await page.evaluate<string[]>('observed.mouse.map(({ type }) => type)')).includes('mouseup'));
    // Chrome has already moved the pointer, so sending a move again would not make the page see it enter.
    await prepare('browser', 'mouseMoved');
    expectToolError(await call('hover', { target: '#agent' }), 'INPUT_INTERRUPTED');
    // A drag that ends early must not leave the button held.
    await page.evaluate("document.addEventListener('mousemove', ({ buttons }) => { window.heldButtons = buttons; })");
    await prepare('browser', 'mouseMoved', 1);
    expectToolError(await call('drag', { from: '#agent', to: '#human' }), 'INPUT_INTERRUPTED');
    await action('hover', { target: '#agent' });
    assert.equal(await page.evaluate('window.heldButtons'), 0);
    await prepare('none', 'none');
    await action('click', { target: '#agent' });
    assert.deepEqual(await page.evaluate('observed.mouse.map(({ type }) => type)'), click);
  });
});

test('an action goes on after the browser stood still for longer than a permit lasts, and each step arrives once', { timeout: 120_000 }, async () => {
  await withHarness({}, async (harness) => {
    const { page, action, tabId } = await openPage(harness, 'Standstill', `${harness.urls.main}/input.html`);
    const worker = await extensionWorker(harness);
    // Chrome opens its gate right before each step, when the permit is there, and between two steps.
    await worker.evaluate(`{
      const send = chrome.debugger.sendCommand.bind(chrome.debugger);
      globalThis.openings = 0; globalThis.stallAt = 0;
      chrome.debugger.sendCommand = async (target, method, params) => {
        if (target.tabId === ${tabId} && method === 'Input.setIgnoreInputEvents' && !params.ignore && ++openings === stallAt) {
          await new Promise((resolve) => setTimeout(resolve, 1_600));
        }
        return send(target, method, params);
      };
    }`);
    for (const [tool, args, steps, seen, value] of [
      ['type', { target: '#editor', text: 'ab', slowly: true }, 8, ['keydown', 'keyup', 'keydown', 'keyup'], 'ab'],
      ['click', { target: '#agent' }, 4, ['mousedown', 'mouseup', 'click'], ''],
      ['drag', { from: '#agent', to: '#human' }, 5, undefined, ''],
    ] as const) {
      for (let at = 1; at <= steps; at += 1) {
        await page.evaluate("document.querySelector('#editor').value = ''; document.querySelector('#editor').focus(); observed.keys.length = 0; observed.mouse.length = 0");
        await worker.evaluate(`openings = 0; stallAt = ${at}`);
        await action(tool, args);
        const where = `${tool}, stalled at opening ${at}`;
        assert.ok(await worker.evaluate<number>('openings') >= at, `${where}: there should be that many`);
        const got = await page.evaluate<{ events: string[]; value: string }>(`({
          events: [...observed.keys, ...(${tool !== 'type'} ? observed.mouse : [])].map(({ type }) => type), value: document.querySelector('#editor').value })`);
        assert.equal(got.value, value, where);
        if (seen) assert.deepEqual(got.events, [...seen], where);
        else for (const type of ['mousedown', 'mouseup']) assert.equal(got.events.filter((each) => each === type).length, 1, `${where}: ${got.events}`);
      }
    }
  });
});

test('a late step that the deadline leaves no time to send again still counts as dispatched', async () => {
  await withHarness({}, async (harness) => {
    const { page, batch, tabId } = await openBrokerPage(harness, 'Late at the deadline', `${harness.urls.main}/input.html`);
    const worker = await extensionWorker(harness);
    await makeStepsLate(worker, tabId);
    // The first action attaches the debugger, which would use up a part of the deadline.
    brokerResult(await batch([{ method: 'Input.dispatchMouseEvent', params: { type: 'mouseMoved', x: 1, y: 1 } }]));
    await page.evaluate('document.querySelector("#editor").focus()');
    await worker.evaluate("globalThis.late = { busy: 'browser', step: 'keyDown' }");
    const error = brokerError(await batch([keyStep('keyDown', 'z'), keyStep('keyUp', 'z')], 1_500, 10_000), 'INPUT_INTERRUPTED');
    assert.equal(error.data?.dispatched, 1);
    assert.deepEqual(await page.evaluate('[document.querySelector("#editor").value, observed.keys]'), ['', []]);
  });
});

test('a page that answers only after the deadline gets its shield back', async () => {
  await withHarness({}, async (harness) => {
    const { page, batch } = await openBrokerPage(harness, 'Late shield', `${harness.urls.main}/input.html`);
    const blocker = async () => String((await dockOn(page).find((node) => node.attributes?.includes('blocker') === true))?.attributes);
    await waitFor(blocker, (attributes) => attributes.includes('blocker'), 'The page should have a shield');
    // The first action attaches the debugger, which waits for the page too.
    brokerResult(await batch([keyStep('keyUp', 'a')]));
    // The page says when it is busy: a timer can also start after the input has arrived.
    let busy = false;
    harness.browser.onEvent = ({ method }) => { if (method === 'Runtime.consoleAPICalled') busy = true; };
    await page.command('Runtime.enable');
    const block = page.evaluate("{ console.log('busy'); const end = Date.now() + 1200; while (Date.now() < end); }");
    await waitFor(async () => busy, Boolean, 'The page should be busy');
    harness.browser.onEvent = undefined;
    brokerError(await batch([keyStep('keyDown', 'a'), keyStep('keyUp', 'a')], 500), 'TIMEOUT');
    await block;
    await delay(200);
    const attributes = await blocker();
    assert.match(attributes, /blocker/);
    assert.doesNotMatch(attributes, /hidden/, 'The shield should be back');
  });
});

test('a permit whose acknowledgement got lost is revoked before the button is let go', async () => {
  await withHarness({}, async (harness) => {
    const { page, batch, tabId } = await openBrokerPage(harness, 'Lost permit', `${harness.urls.main}/input.html`);
    const worker = await extensionWorker(harness);
    await worker.evaluate(`{
      globalThis.order = [];
      const send = chrome.debugger.sendCommand.bind(chrome.debugger);
      chrome.debugger.sendCommand = (target, method, params) => {
        if (params?.type === 'mouseReleased') order.push('mouseReleased');
        return send(target, method, params);
      };
      chrome.runtime.onConnect.addListener((port) => {
        if (port.sender?.tab?.id !== ${tabId}) return;
        const post = port.postMessage.bind(port);
        port.postMessage = (message) => {
          if (/^gate-(permit|revoke)$/.test(message.type)) order.push(message.permit ? 'permit ' + message.permit.press : message.type);
          // The page gets the permit for the release, and its answer matches no request.
          post(message.permit?.press === 'up' ? { ...message, id: -1 } : message);
        };
      });
    }`);
    // The old page still answers for a moment after the call, and a question can get lost between the two pages.
    await page.evaluate('globalThis.old = true; location.reload()').catch(() => undefined);
    const loaded = () => page.evaluate("!globalThis.old && document.readyState === 'complete' && !!document.querySelector('#agent')")
      .catch((error: Error) => { if (isNavigating(error)) return false; throw error; });
    await waitFor(loaded, Boolean, 'The page should load again');
    brokerResult(await batch([{ method: 'Input.dispatchMouseEvent', params: { type: 'mouseMoved', x: 1, y: 1 } }]));
    const at = await center(page, '#agent');
    await worker.evaluate('void (order.length = 0)');
    const mouse = (type: string, buttons: number) => (
      { method: 'Input.dispatchMouseEvent' as const, params: { type, ...at, button: 'left', buttons, clickCount: 1 } });
    void batch([mouse('mousePressed', 1), mouse('mouseReleased', 0)], 900).catch(() => undefined);
    const order = await waitFor(() => worker.evaluate<string[]>('order'), (entries) => entries.includes('mouseReleased'), 'The button should be released');
    assert.equal(order[order.indexOf('mouseReleased') - 1], 'gate-revoke', order.join());
    assert.ok(order.includes('permit up'), order.join());
    assert.deepEqual(await page.evaluate("observed.mouse.map(({ type }) => type)"), ['mousedown'], 'The page should not get a click');
  });
});

test('an action that ends right after its native drop does not leave the button held', async () => {
  await withHarness({}, async (harness) => {
    const { page, batch, tabId } = await openBrokerPage(harness, 'Held button', `${harness.urls.main}/drag.html`);
    const worker = await extensionWorker(harness);
    await worker.evaluate(`{
      globalThis.sent = [];
      const send = chrome.debugger.sendCommand.bind(chrome.debugger);
      let lost = false;
      chrome.debugger.sendCommand = async (target, method, params) => {
        if (target.tabId !== ${tabId}) return send(target, method, params);
        // The first command after the drop is lost, so the queue ends the action there. Cleanup sends it again and loses the answer.
        if (sent.at(-1) === 'drop' && method === 'Input.setIgnoreInputEvents' && !params.ignore) {
          if (lost) await send(target, method, params);
          lost = true;
          return new Promise(() => {});
        }
        const result = await send(target, method, params);
        if (params?.type) sent.push(params.type);
        return result;
      };
    }`);
    brokerResult(await batch([{ method: 'Input.dispatchMouseEvent', params: { type: 'mouseMoved', x: 1, y: 1 } }]));
    const { pointer, native } = buildDragPaths(await center(page, '#native'), await center(page, '#drop'));
    // The queue ends the action 3 s after its deadline, which is longer than the test's wire waits.
    void batch([...pointer, ...native], 1_500).catch(() => undefined);
    await waitFor(() => page.evaluate('drags'), (drags) => Array.isArray(drags) && drags.length === 1, 'The card should drop');
    // The page's :active cannot show this: Chrome clears it at the end of a drag, and may or may not set it again.
    await waitFor(() => worker.evaluate<string[]>('sent'), (sent) => sent.at(-1) === 'drop', 'The button should still be held after the drop');
    // The action may last 4.5 s, and its cleanup waits up to 2.6 s for the lost answers before it lets go.
    await waitFor(() => worker.evaluate<string[]>('sent'), (sent) => sent.at(-1) === 'mouseReleased',
      'The button should be released', 10_000);
    assert.equal(await page.evaluate("document.querySelector('#native').matches(':active')"), false);
  });
});

test('the native gate opens again when Chrome never answered the command that closed it', async () => {
  await withHarness({}, async (harness) => {
    const { batch, tabId } = await openBrokerPage(harness, 'Lost close', `${harness.urls.main}/input.html`);
    const worker = await extensionWorker(harness);
    await worker.evaluate(`{
      globalThis.gate = [];
      const send = chrome.debugger.sendCommand.bind(chrome.debugger);
      chrome.debugger.sendCommand = async (target, method, params) => {
        const result = await send(target, method, params);
        if (target.tabId !== ${tabId} || method !== 'Input.setIgnoreInputEvents') return result;
        gate.push(params.ignore);
        return gate.length === 1 ? new Promise(() => {}) : result;
      };
    }`);
    void batch([keyStep('keyDown', 'a')], 500).catch(() => undefined);
    await waitFor(() => worker.evaluate<boolean[]>('gate'), (gate) => gate.length > 1 && gate.at(-1) === false, 'The gate should open again');
  });
});

test('an action that ends in the middle of a key lets go of it, and the page hears of it', async () => {
  await withHarness({}, async (harness) => {
    const { page, batch } = await openBrokerPage(harness, 'Held key', `${harness.urls.main}/input.html`);
    await page.evaluate("document.querySelector('#editor').focus()");
    const key = (type: string, name: string, code: string, delayMs = 0) => (
      { method: 'Input.dispatchKeyEvent' as const, delayMs, params: { type, key: name, code, ...(type === 'keyDown' && name === 'a' ? { text: 'a' } : {}) } });
    const reply = await batch([
      key('keyDown', 'Shift', 'ShiftLeft'), key('keyDown', 'a', 'KeyA'), key('keyUp', 'a', 'KeyA', 20_000), key('keyUp', 'Shift', 'ShiftLeft'),
    ], 3_000, 30_000);
    assert.equal(brokerError(reply, 'INPUT_INTERRUPTED').data?.dispatched, 2);
    const keys = () => page.evaluate<string>("observed.keys.map(({ type, key }) => type + ' ' + key).filter((entry) => !entry.startsWith('keypress')).join()");
    await waitFor(keys, (seen) => seen === 'keydown Shift,keydown a,keyup a,keyup Shift', 'Both keys should be let go');
  });
});
