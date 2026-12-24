import assert from 'node:assert/strict';
import { test } from 'node:test';
import { expectToolError, waitFor } from './g1-tools.ts';
import { center, openPage } from './g2-tools.ts';
import { focusWindow } from './g3-tools.ts';
import { withHarness } from './harness.ts';
import { dockOn } from './person.ts';

type Opened = Awaited<ReturnType<typeof openPage>>;
const frameStyle = 'position: fixed; left: 40px; top: 40px; width: 420px; height: 220px';

/**
 * Writes a document anew, as `document.open()` does, and puts the page's own listeners on it in the same task, so that
 * they come before any that the overlay adds.
 */
const write = (name: string, { stop = false } = {}) => `{
  document.open();
  window.got = [];
  window.read = [];
  addEventListener('message', (event) => { read.push(event.data); ${stop ? 'event.stopImmediatePropagation();' : ''} }, true);
  document.write('<!doctype html><title>Written</title><button id="${name}-go">Go</button> <input id="${name}-field"> <p id="${name}-spot">Spot</p>');
  document.close();
  document.querySelector('#${name}-go').addEventListener('click', ({ isTrusted }) => { if (isTrusted) got.push('click'); });
  document.querySelector('#${name}-spot').addEventListener('mouseenter', ({ isTrusted }) => { if (isTrusted) got.push('hover'); });
}`;

async function works({ action }: Opened, name: string, evaluate: (expression: string) => Promise<unknown>) {
  await action('click', { target: `#${name}-go` });
  await action('type', { target: `#${name}-field`, text: 'written', clear: true });
  await action('hover', { target: `#${name}-spot` });
  assert.deepEqual(await evaluate(`[got, document.querySelector('#${name}-field').value]`), [['click', 'hover'], 'written']);
}

/** Runs the Person's input while an action of the Agent is at work. */
async function duringAction({ page, reply }: Opened, input: () => Promise<unknown>) {
  const running = reply('evaluate', { expression: 'window.running = true, new Promise((resolve) => setTimeout(resolve, 800))' });
  await waitFor(() => page.evaluate('window.running'), Boolean, 'The action should run');
  await input();
  await running;
  await page.evaluate('void (window.running = false)');
}

const addFrame = (id: string, src?: string, style = frameStyle) => `void (() => {
  const frame = document.createElement('iframe');
  Object.assign(frame, { id: '${id}'${src ? `, src: ${JSON.stringify(src)}` : ''} });
  frame.style.cssText = '${style}';
  document.body.append(frame);
})()`;

test('the Agent clicks, types and hovers in a frame that the page writes, again and again', async () => {
  await withHarness({}, async (harness) => {
    const opened = await openPage(harness, 'Written frame', `${harness.urls.main}/waits.html`);
    const { page } = opened;
    await page.evaluate(addFrame('own'));
    const inFrame = (expression: string) => page.evaluate(`document.querySelector('#own').contentWindow.eval(${JSON.stringify(expression)})`);
    for (let round = 0; round < 3; round += 1) {
      await inFrame(write('own', { stop: true }));
      await works(opened, 'own', inFrame);
      assert.deepEqual(await inFrame('read'), [], 'The page should see nothing of what the overlays say to each other');
    }
    // The page around it writes it too, and at once when the frame is there.
    await page.evaluate(`{
      ${addFrame('late', undefined, frameStyle.replace('top: 40px', 'top: 300px'))};
      document.querySelector('#late').contentWindow.eval(${JSON.stringify(write('late'))});
    }`);
    await works(opened, 'late', (expression) => page.evaluate(`document.querySelector('#late').contentWindow.eval(${JSON.stringify(expression)})`));
  });
});

test('the Agent works in a page that writes itself again, and the Person\'s input stays out', async () => {
  await withHarness({}, async (harness) => {
    const opened = await openPage(harness, 'Written page', `${harness.urls.main}/waits.html`);
    const { page, windowId, readSpace } = opened;
    await focusWindow(harness, windowId);
    const dock = dockOn(page);
    const click = async (button: string, control: string) => {
      await dock.click(button);
      await waitFor(async () => (await readSpace())?.control, (now) => now === control, `${button} should lead to ${control}`);
    };
    for (let round = 0; round < 3; round += 1) {
      await page.evaluate(write('page'));
      await works(opened, 'page', (expression) => page.evaluate(expression));
      await page.evaluate("void (got.length = 0, document.querySelector('#page-field').focus())");
      const go = await center(page, '#page-go');
      await duringAction(opened, async () => { await page.click(go); await page.keys({ key: 'q', code: 'KeyQ', text: 'q' }); });
      assert.deepEqual(await page.evaluate("[got, document.querySelector('#page-field').value]"), [[], 'written']);
      // Enter on the first button of the Dock, which no pointer event can stand in for.
      await page.keys({ key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
      await page.keys({ key: 'Enter', code: 'Enter', text: '\r', windowsVirtualKeyCode: 13 });
      await waitFor(async () => (await readSpace())?.control, (now) => now === 'USER_CONTROL', 'Enter on Take over should work');
      await click('Give back', 'AGENT_CONTROL');
      await click('Pause', 'AGENT_PAUSED');
      await click('Resume', 'AGENT_CONTROL');
      await click('Take over', 'USER_CONTROL');
      // The page can write itself while the Person has it.
      await page.evaluate(write('page'));
      await click('Give back', 'AGENT_CONTROL');
    }
  });
});

test('a frame of another site that writes itself works, and a page cannot use the overlay\'s message for another frame', async () => {
  await withHarness({}, async (harness) => {
    const opened = await openPage(harness, 'Written by itself', `${harness.urls.main}/waits.html`);
    const { page, action, call } = opened;
    const url = (name: string) => `${harness.urls.localhost}/frame.html?name=${name}`;
    await page.evaluate(addFrame('self', url('self')));
    await page.evaluate(addFrame('other', url('other'), frameStyle.replace('top: 40px', 'top: 300px')));
    const { frames } = await waitFor(() => action<{ frames: { url: string; frameId: string }[] }>('frames'),
      ({ frames }) => ['self', 'other'].every((name) => frames.some((frame) => frame.url === url(name))), 'The frames should load');
    const { frameId } = frames.find((frame) => frame.url === url('self'))!;
    const inFrame = (expression: string) => call('evaluate', { frameId, expression });
    for (let round = 0; round < 2; round += 1) {
      await inFrame(write('self'));
      await works(opened, 'self', inFrame);
    }
    // The frame keeps the message from its overlay, and the page around it passes it on to the other frame.
    await inFrame(`{ ${write('self', { stop: true })}; setInterval(() => { for (const data of read.splice(0)) parent.postMessage(data, '*'); }); }`);
    await page.evaluate(`{
      window.passed = 0;
      addEventListener('message', ({ data }) => { passed += 1; document.querySelector('#other').contentWindow.postMessage(data, '*'); });
    }`);
    assert.match(expectToolError(await call('click', { target: '#self-go' }), 'TIMEOUT'), /did not answer/);
    assert.ok(await page.evaluate<number>('passed') > 0, 'The page should have passed the message on');
    assert.deepEqual(await inFrame('got'), []);
  });
});

test('a page that wrote itself connects again when it comes back from the browser\'s memory', async () => {
  await withHarness({}, async (harness) => {
    const opened = await openPage(harness, 'Written and kept', `${harness.urls.main}/waits.html`);
    const { page } = opened;
    const arrive = (path: string) => waitFor(() => page.evaluate('location.pathname + document.readyState').catch(() => ''),
      (state) => state === `${path}complete`, `The tab should come to ${path}`);
    // Chrome does not promise to keep a page.
    for (let tries = 0; ; tries += 1) {
      assert.ok(tries < 8, 'Chrome never kept the page');
      await page.evaluate(write('kept'));
      await page.evaluate("void (location.href = '/results.html')");
      await arrive('/results.html');
      await page.evaluate('void history.back()');
      await arrive('/waits.html');
      if (await page.evaluate('Array.isArray(window.got)')) break;
    }
    await works(opened, 'kept', (expression) => page.evaluate(expression));
  });
});
