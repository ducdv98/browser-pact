import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { away, countClosings, editor, finishes, openDockPage, pausedWhileTyping, shortText, slowly, text, typed, typing } from './dock-tools.ts';
import { expectToolError, toolResult, waitFor } from './g1-tools.ts';
import { center } from './g2-tools.ts';
import { extensionWorker } from './g3-tools.ts';
import { withHarness } from './harness.ts';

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
      const running = call('type', slowly());
      await typing(opened);
      await page.clickOnce(await point(label));
      if (label === 'Pause') {
        await pausedWhileTyping(opened, text, 'One click on Pause');
        await finishes(opened, running, text);
        continue;
      }
      await waitFor(control, (value) => value === wanted, `One click on ${label}`);
      expectToolError(await running, wanted === 'STOPPED' ? 'STOPPED' : 'USER_IN_CONTROL');
      if (next === 'Give back') await page.clickOnce(await point(next));
    }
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
    const { page, call, point } = opened;
    for (let time = 0; time < 6; time++) {
      await page.evaluate('observed.keys.length = 0');
      const action = call('type', slowly(shortText));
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
      await pausedWhileTyping(opened, shortText, `Click ${time + 1}`);
      await finishes(opened, action, shortText);
      await page.moveMouse(away);
    }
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
    const { page, call, point } = opened;
    const human = await center(page, '#human');
    for (let time = 0; time < 5; time++) {
      await page.evaluate('observed.keys.length = observed.mouse.length = 0');
      const action = call('type', slowly(shortText));
      await typing(opened);
      const button = await point('Pause');
      await page.click(human);
      await page.clickOnce(button);
      await pausedWhileTyping(opened, shortText, `Click ${time + 1}`);
      await finishes(opened, action, shortText);
      assert.deepEqual(await page.evaluate("observed.mouse.filter(({ id }) => id === 'human')"), []);
      await page.moveMouse(away);
    }
  });
});

test('one click works on a Dock over a modal dialog, and only the mouse on it holds the gate open', async () => {
  await withHarness({}, async (harness) => {
    const opened = await openDockPage(harness);
    const { page, call, point } = opened;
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
    const action = call('type', slowly());
    await typing(opened);
    await page.clickOnce(await point('Pause'));
    await pausedWhileTyping(opened, text, 'One click on Pause');
    await finishes(opened, action, text);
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
      let presses = 0;
      while (!done() && await editor(opened) !== text) {
        presses += 1;
        await page.keys({ key: '7', code: 'Digit7', text: '7', windowsVirtualKeyCode: 55 });
        await page.moveMouse(button);
        await page.click(human);
        await delay(10);
      }
      assert.ok(presses > 0, 'The Person should have pressed keys while the Agent typed');
    });
    assert.equal(await editor(opened), text);
    assert.deepEqual(await page.evaluate('observed.keys.filter(({ key }) => key === "7")'), []);
    assert.deepEqual(await page.evaluate('observed.mouse'), []);
  });
});
