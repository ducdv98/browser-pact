import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { expectToolError, toolResult, waitFor } from './g1-tools.ts';
import { brokerResult, center, openBrokerPage, openPage, snapshotRef, textBlock } from './g2-tools.ts';
import { extensionWorker } from './g3-tools.ts';
import { withHarness } from './harness.ts';
import { dockOn } from './person.ts';

test('an Agent sees, clicks, types, navigates, and gives control to the Person', async () => {
  await withHarness({}, async (harness) => {
    const url = `${harness.urls.main}/input.html`;
    const { page, call, reply, action, spaceId, readSpace } = await openPage(harness, 'Engine acceptance', url);
    const snapshot = textBlock(await reply('snapshot'));
    assert.equal(snapshot.split('\n')[0], `url: ${url}`);
    assert.equal(snapshot.split('\n')[1], 'title: Input lab');
    assert.doesNotMatch(snapshot, /Take over|Give back|browser-pact-overlay/);

    const buttonRef = snapshotRef(snapshot, 'button', 'Agent target');
    const receipt = await action<{ clicked: string; at: { x: number; y: number } }>('click', { target: buttonRef });
    assert.match(receipt.clicked, /Agent target/i);
    assert.deepEqual(receipt.at, await center(page, '#agent'));
    assert.equal(await page.evaluate('document.querySelector("#status").value'), 'Agent target clicked');
    const capabilities = await action<{ inputGate: boolean }>('capabilities');
    assert.equal(capabilities.inputGate, true);
    for (const [type, buttons] of [['mousePressed', 1], ['mouseReleased', 0]]) {
      toolResult(await call('cdp', { method: 'Input.dispatchMouseEvent', params: {
        ...receipt.at, type, button: 'left', buttons, clickCount: 1,
      } }));
    }
    assert.equal(await page.evaluate('observed.mouse.filter(x => x.type === "click" && x.id === "agent").length'), 2);

    const typed = await action<{ value: string }>('type', {
      target: snapshotRef(snapshot, 'textbox', 'Editor'), text: 'Order 42', clear: true, submit: true,
    });
    assert.equal(typed.value, 'Order 42');
    assert.deepEqual(await page.evaluate('[document.querySelector("#editor").value, observed.submissions]'), ['Order 42', 1]);

    const dock = dockOn(page);
    await dock.click('Take over');
    expectToolError(await call('click', { target: '#agent' }), 'USER_IN_CONTROL');
    const point = await center(page, '#human');
    await page.click(point);
    assert.equal(await page.evaluate('observed.mouse.filter(x => x.type === "click" && x.id === "human").length'), 1);
    await dock.click('Give back');
    await waitFor(readSpace, (space) => space?.control === 'AGENT_CONTROL', 'The Agent should regain control');

    const next = `${harness.urls.extra}/input-next.html`;
    const navigation = await reply('navigate', { url: next, snapshot: true });
    assert.equal(JSON.parse(textBlock(navigation)).url, next);
    assert.match(textBlock(navigation, 1), /heading "Next input document"/);
    assert.equal(
      await call('click', { target: buttonRef }),
      `ELEMENT_NOT_FOUND: Ref ${buttonRef} is unknown or stale (the page navigated or a newer snapshot replaced it). Take a new browser_snapshot.`,
    );

    const handoff = await harness.callTool(0, 'space_handoff', { spaceId, reason: 'Review the fresh editor' });
    toolResult(handoff);
    expectToolError(await call('type', { target: '#fresh', text: 'Agent' }), 'USER_IN_CONTROL');
    await page.click(await center(page, '#fresh'));
    await page.keys({ key: 'h', code: 'KeyH', text: 'h' });
    assert.equal(await page.evaluate('document.querySelector("#fresh").value'), 'h');
    toolResult(await harness.callTool(0, 'space_resume', { spaceId }));
    await dock.click('Pause');
    await dock.button('Resume');
    assert.equal((await readSpace())?.control, 'AGENT_PAUSED');
    const pending = call('type', { target: '#fresh', text: 'late' });
    await dock.click('Stop');
    expectToolError(await pending, 'STOPPED');
    assert.equal(await page.evaluate('document.querySelector("#fresh").value'), 'h');
  });
});

test('capabilities reports whether this tab supports the input gate', async () => {
  await withHarness({}, async (harness) => {
    const { action, tabId } = await openPage(harness, 'Input gate capabilities', `${harness.urls.main}/input.html`);
    const read = async () => {
      const { domains, inputGate } = await action<{ domains: Record<string, boolean>; inputGate: boolean }>('capabilities');
      assert.equal(domains.Page, true);
      return { inputGate, input: domains.Input };
    };
    const available = await read();
    const worker = await extensionWorker(harness);
    await worker.evaluate(`{
      const send = chrome.debugger.sendCommand.bind(chrome.debugger);
      chrome.debugger.sendCommand = async (target, method, params) => {
        if (target.tabId === ${tabId} && method === 'Input.setIgnoreInputEvents') {
          throw new Error('Input.setIgnoreInputEvents is unavailable');
        }
        return send(target, method, params);
      };
    }`);
    const unavailable = await read();
    assert.deepEqual({ available, unavailable }, {
      available: { inputGate: true, input: true },
      unavailable: { inputGate: false, input: false },
    });
  });
});

test('a 120-event typing burst admits all 60 Agent keys and none of 10,001 Person clicks', async (t) => {
  await withHarness({}, async (harness) => {
    const { page, call, spaceId } = await openPage(harness, 'Typing under load', `${harness.urls.main}/input.html`);
    toolResult(await harness.callTool(0, 'spaces_switch', { spaceId }));
    const text = 'abcdefghijklmnopqrstuvwxyz0123456789abcdefghijklmnopqrstuvwx';
    assert.equal(text.length, 60);
    const point = await center(page, '#human');
    const firstKey = page.evaluate(`new Promise(resolve => {
      function onKey(event) {
        if (!event.isTrusted) return;
        document.querySelector('#editor').removeEventListener('keydown', onKey);
        resolve(performance.timeOrigin + performance.now());
      }
      document.querySelector('#editor').addEventListener('keydown', onKey);
    })`);
    const action = call('type', { target: '#editor', text, slowly: true });
    const first = await Promise.race([
      firstKey.then((timestamp) => ({ timestamp, state: 'typing' as const })),
      action.then((result) => ({ result, state: 'done' as const })),
    ]);
    if (first.state === 'done') {
      toolResult(first.result);
      assert.fail('Typing returned before the first trusted key was observed');
    }

    const flood = await page.clickBurst(point, 10_001);
    const receipt = toolResult<{ value: string }>(await action);
    assert.equal(receipt.value, text);
    const observed = await page.evaluate<{
      keys: { type: string; key: string; id: string; time: number }[];
      mouse: { type: string; id: string }[];
    }>('observed');
    // check:g6 reads this line from the hosted log, so it comes before the assertions.
    t.diagnostic(`input-isolation ${JSON.stringify({
      personClicks: flood.count,
      personEventsLanded: observed.mouse.filter(({ id }) => id === 'human').length,
      agentKeys: text.length,
      agentKeysLanded: observed.keys.filter(({ type, id }) => type === 'keydown' && id === 'editor').length,
    })}`);
    assert.equal(observed.keys.length, 120);
    assert.deepEqual(observed.keys.map(({ key, type, id }) => [key, type, id]),
      [...text].flatMap((key) => [[key, 'keydown', 'editor'], [key, 'keyup', 'editor']]));
    assert.equal(observed.mouse.filter(({ id }) => id === 'human').length, 0);
    assert.equal(flood.count, 10_001);
    assert.ok(flood.sentAt < observed.keys.at(-1)!.time, 'All Person events must be sent before the last Agent key');
    assert.equal(await page.evaluate('document.querySelector("#editor").value'), text);

    await page.click(point);
    assert.equal(await page.evaluate('observed.mouse.filter(x => x.id === "human").length'), 0);
    await dockOn(page).click('Take over');
    await page.click(point);
    assert.equal(await page.evaluate('observed.mouse.filter(x => x.id === "human" && x.type === "click").length'), 1);
  });
});

test('slow typing keeps its pace in a browser that runs the extension worker\'s timers late', async () => {
  // macOS delays the timers of a process without a visible page by up to 80 ms. Here it is 200 ms, to tell it from a busy machine.
  const workerSetup = `{
    const { setTimeout } = globalThis;
    globalThis.setTimeout = (run, ms = 0, ...args) => setTimeout(run, ms > 0 ? ms + 200 : ms, ...args);
  }`;
  await withHarness({ workerSetup }, async (harness) => {
    const { page, action } = await openPage(harness, 'Late timers', `${harness.urls.main}/input.html`);
    const text = 'abcdefghijklmnopqrstuvwxyz';
    assert.equal((await action<{ value: string }>('type', { target: '#editor', text, slowly: true })).value, text);
    const times = await page.evaluate<number[]>('observed.keys.filter(({ type }) => type === "keydown").map(({ time }) => time)');
    const gaps = times.slice(1).map((time, index) => time - times[index]).sort((a, b) => a - b);
    assert.ok(gaps[gaps.length >> 1] < 200, `The gaps between the keys in ms: ${gaps.map(Math.round).join(' ')}`);
  });
});

test('a Person\'s clicks and keys stay off a frame that the page wrote itself, while the Agent uses its pointer', async () => {
  await withHarness({}, async (harness) => {
    const { page, batch } = await openBrokerPage(harness, 'Written frame', `${harness.urls.main}/input.html`);
    // document.open() takes the listeners of the Shield away with those of the page.
    await page.evaluate(`{
      window.got = [];
      const frame = document.createElement('iframe');
      frame.style = 'position: fixed; left: 300px; top: 50px; width: 300px; height: 200px';
      document.body.append(frame);
      const inner = frame.contentDocument;
      inner.open();
      inner.write('<input id="field" style="width: 200px; height: 100px">');
      inner.close();
      for (const type of ['pointerdown', 'mousedown', 'mouseup', 'click', 'keydown']) {
        inner.addEventListener(type, (event) => { if (event.isTrusted) got.push(type); });
      }
      inner.querySelector('#field').focus();
    }`);
    await delay(500);
    let done = false;
    const agent = (async () => {
      while (!done) {
        brokerResult(await batch(Array.from({ length: 30 }, (_, step) => (
          { method: 'Input.dispatchMouseEvent' as const, params: { type: 'mouseMoved', x: 2 + step % 2, y: 2 }, delayMs: 20 })), 8_000, 10_000));
      }
    })();
    const at = { x: 380, y: 100 };
    const person = (async () => {
      await delay(100);
      for (let time = 0; time < 100; time++) {
        const sent = [page.moveMouse({ x: at.x + time % 20, y: at.y }), page.pressMouse(at), page.releaseMouse(at),
          page.keys({ key: '7', code: 'Digit7', text: '7', windowsVirtualKeyCode: 55 })];
        await Promise.race([Promise.allSettled(sent), delay(100)]);
        await delay(7);
      }
    })().finally(() => { done = true; });
    await Promise.all([agent, person]);
    assert.deepEqual(await page.evaluate('got'), []);
  });
});
