import assert from 'node:assert/strict';
import { test } from 'node:test';
import { expectToolError, waitFor } from './g1-tools.ts';
import { content, openPage } from './g2-tools.ts';
import { clickAt, hook } from './g3-tools.ts';
import type { Harness, PersonPage } from './g3-tools.ts';
import { withHarness } from './harness.ts';

const button = hook('give-back-pick');
const status = hook('give-back-pick-status');
const row = hook('give-back-pointer');

async function setup(harness: Harness, url: string) {
  const tab = await openPage(harness, 'Give-back pointers', url);
  const panelId = await harness.person.openTab(tab.windowId, `chrome-extension://${harness.extensionId}/panel.html`);
  const panel = await harness.person.connectTab(panelId);
  await harness.person.extension.evaluate(`chrome.tabs.update(${tab.tabId}, { active: true })`);
  await waitFor(() => panel.evaluate(`document.querySelector('${hook('panel-take-over')}')?.checkVisibility()`),
    Boolean, 'Show Take over in the side panel');
  // The address arrives after the first render and pushes the buttons down.
  await waitFor(() => panel.evaluate(`document.querySelector('#tab-address')?.checkVisibility()`),
    Boolean, 'Show the address of the tab in the side panel');
  await clickAt(panel, hook('panel-take-over'));
  await waitFor(tab.readSpace, (space) => space?.control === 'USER_CONTROL', 'The Person takes over');
  return { ...tab, panel };
}

async function picking(panel: PersonPage, active: boolean) {
  await waitFor(() => panel.evaluate(`document.querySelector('${button}')?.getAttribute('aria-pressed')`),
    (value) => value === String(active), active ? 'Start pointing' : 'End pointing');
}

async function pointerCount(panel: PersonPage, expected: number) {
  await waitFor(() => panel.evaluate(`document.querySelectorAll('${row}').length`),
    (value) => value === expected, `Show ${expected} element pointers`);
}

test('a trusted pick blocks page input and sends an actionable ref and a masked description without draft text', async () => {
  await withHarness({}, async (harness) => {
    const url = `${harness.urls.main}/small-viewport.html?token=address-secret`;
    const tab = await setup(harness, url);
    const { panel, page } = tab;
    await page.evaluate(`{
      document.body.innerHTML = '<input id="focus"><form><button id="p" style="position:fixed;left:35px;top:70px"><span>Review order</span></button></form><button id="forgery" type="button" hidden>Forged pointer</button>';
      document.querySelector('#focus').focus();
      window.events = [];
      for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'focusin', 'submit']) {
        window.addEventListener(type, e => {
          if (e.isTrusted) events.push(type);
          if (type === 'submit') e.preventDefault();
        }, true);
      }
    }`);
    await panel.evaluate(`document.querySelector('${button}')?.click()`);
    await picking(panel, false);
    await clickAt(panel, button);
    await picking(panel, true);
    await page.evaluate(`{
      window.postMessage({type:'give-back-pick', action:'cancel'}, '*');
      document.querySelector('#forgery').dispatchEvent(new MouseEvent('click', {bubbles:true, clientX:47, clientY:77}));
      window.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape'}));
    }`);
    await clickAt(page, '#p span');
    await pointerCount(panel, 1);
    await picking(panel, false);
    assert.deepEqual(await page.evaluate('events'), []);
    assert.equal(await page.evaluate('document.activeElement.id'), 'focus');
    assert.equal(await page.evaluate('location.href'), url);

    await clickAt(panel, hook('panel-give-back'));
    await waitFor(tab.readSpace, (space) => space?.control === 'AGENT_CONTROL', 'Give back');
    const [note] = content(await tab.reply('evaluate', { expression: '42' })).slice(1);
    assert.ok(note?.type === 'text');
    assert.equal(note._meta?.['browser-pact/give-back-note'], true);
    assert.match(note.text, /button.*Review order/);
    assert.match(note.text, /small-viewport\.html\?token=.*redacted/);
    assert.doesNotMatch(note.text, /address-secret/);
    const ref = note.text.match(/@\d+/)?.[0];
    assert.ok(ref);
    await tab.action('click', { target: ref });
    assert.ok((await page.evaluate<string[]>('events')).includes('submit'));
    assert.equal(content(await tab.reply('evaluate', { expression: '42' })).length, 1);
  });
});

test('picks in nested frames and retains field descriptions after removal', async () => {
  await withHarness({}, async (harness) => {
    const tab = await setup(harness, `${harness.urls.main}/small-viewport.html`);
    const { panel, page } = tab;
    const frameUrl = `${harness.urls.localhost}/small-viewport.html?password=frame-secret`;
    await page.evaluate(`new Promise(resolve => {
      const frame = document.createElement('iframe');
      frame.style.cssText = 'position:fixed;left:40px;top:80px;width:360px;height:230px;border:0';
      frame.src = ${JSON.stringify(frameUrl)};
      frame.onload = resolve;
      document.body.replaceChildren(frame);
    })`);
    const targets = await harness.browser.send<{ targetInfos: { targetId: string; url: string }[] }>('Target.getTargets');
    const remote = targets.targetInfos.find(({ url }) => url === frameUrl);
    assert.ok(remote);
    const child = await harness.browser.attach(remote.targetId);
    await child.evaluate(`new Promise(resolve => {
      const inner = document.createElement('iframe');
      inner.style.cssText = 'position:fixed;left:20px;top:20px;border:0';
      inner.srcdoc = '<label>Account password <input type="password" value="field-secret"></label><button>Confirm</button>';
      inner.onload = () => {
        inner.contentDocument.querySelector('button').onclick = () => { window.clicked = true; };
        resolve();
      };
      document.body.replaceChildren(inner);
    })`);
    const points = await child.evaluate<{ x: number; y: number }[]>(`[...document.querySelector('iframe').contentDocument.querySelectorAll('input, button')].map(node => {
      const { x, y, width, height } = node.getBoundingClientRect();
      return { x: 60 + x + width / 2, y: 100 + y + height / 2 };
    })`);
    for (const [index, point] of points.entries()) {
      await clickAt(panel, button);
      await picking(panel, true);
      await page.click(point);
      await pointerCount(panel, index + 1);
    }
    assert.equal(await child.evaluate('window.clicked'), undefined);
    await child.evaluate(`document.querySelector('iframe').contentDocument.querySelector('input').remove()`);
    await clickAt(panel, hook('panel-give-back'));
    await waitFor(tab.readSpace, (space) => space?.control === 'AGENT_CONTROL', 'Give back');
    const [, note] = content(await tab.reply('evaluate', { expression: '42' }));
    assert.ok(note?.type === 'text');
    assert.match(note.text, /Account password/);
    assert.match(note.text, /about:srcdoc/);
    assert.doesNotMatch(note.text, /field-secret|frame-secret/);
    const [gone, confirm] = note.text.match(/@\d+/g) ?? [];
    assert.ok(gone && confirm);
    expectToolError(await tab.call('click', { target: gone }), 'ELEMENT_NOT_FOUND');
    await tab.action('click', { target: confirm });
    assert.equal(await child.evaluate('window.clicked'), true);
    const [snapshot] = content(await tab.reply('snapshot', { root: confirm }));
    assert.ok(snapshot?.type === 'text');
    assert.match(snapshot.text, /button "Confirm"/);
  });
});

test('pointer labels keep names and omit text held by native and custom fields', async () => {
  await withHarness({}, async (harness) => {
    const tab = await setup(harness, `${harness.urls.main}/small-viewport.html`);
    const { panel, page } = tab;
    await page.evaluate(`{
      document.body.innerHTML = \`<main style="position:fixed;left:40px;top:70px">
        <div id="textbox" role="textbox">textbox-value</div>
        <div id="searchbox" role="searchbox" aria-label="Search orders">searchbox-value</div>
        <div contenteditable><span id="editable" role="group">editable-value</span></div>
        <div style="position:absolute;left:500px" role="slider"><span id="slider-value">slider-value</span></div>
        <button id="slider-name" aria-labelledby="slider-value">Adjust quantity</button><br>
        <button id="summary" aria-labelledby="label spin combo list native output custom">Details</button>
        <span id="label">Order details</span>
        <div id="spin" role="spinbutton">spin-value</div>
        <div id="combo" role="combobox">combo-value</div>
        <div id="list" role="listbox"><div role="option">list-value</div></div>
        <textarea id="native">native-value</textarea>
        <output id="output">output-value</output>
        <div id="custom" aria-valuetext="value">custom-value</div>
      </main>\`;
    }`);
    for (const [index, id] of ['textbox', 'searchbox', 'editable', 'slider-name', 'summary'].entries()) {
      await clickAt(panel, button);
      await picking(panel, true);
      await clickAt(page, `#${id}`);
      await pointerCount(panel, index + 1);
    }
    await clickAt(panel, hook('panel-give-back'));
    await waitFor(tab.readSpace, (space) => space?.control === 'AGENT_CONTROL', 'Give back');
    const [, note] = content(await tab.reply('evaluate', { expression: '42' }));
    assert.ok(note?.type === 'text');
    assert.doesNotMatch(note.text, /-value/);
    assert.match(note.text, /textbox at /);
    assert.match(note.text, /searchbox "Search orders"/);
    assert.match(note.text, /button "Adjust quantity"/);
    assert.match(note.text, /button "Order details"/);
  });
});

test('shows when content cannot be picked and keeps a closed shadow pointer distinct from refs after navigation', async () => {
  await withHarness({}, async (harness) => {
    const url = `${harness.urls.main}/small-viewport.html`;
    const tab = await setup(harness, url);
    const { panel, page } = tab;
    // An embedded document with no reachable node underneath its surface.
    await page.evaluate(`{
      document.body.innerHTML = '<object type="application/x-test" style="position:fixed;left:20px;top:60px;width:100px;height:40px"></object><div id="shadow"></div>';
      document.querySelector('#shadow').attachShadow({mode: 'closed'}).innerHTML =
        '<button style="position:fixed;left:20px;top:130px">Shadow choice</button>';
    }`);
    await clickAt(panel, button);
    await picking(panel, true);
    await page.click({ x: 40, y: 80 });
    await waitFor(() => panel.evaluate<string | undefined>(`document.querySelector('${status}')?.textContent`),
      (value) => /cannot be pointed at/.test(value ?? ''), 'Explain why pointing could not reach the content');
    await pointerCount(panel, 0);
    await clickAt(panel, button);
    await picking(panel, true);
    await page.click({ x: 45, y: 140 });
    await pointerCount(panel, 1);
    await clickAt(panel, hook('panel-give-back'));
    await waitFor(tab.readSpace, (space) => space?.control === 'AGENT_CONTROL', 'Give back');
    const [, note] = content(await tab.reply('evaluate', { expression: '42' }));
    assert.ok(note?.type === 'text');
    assert.match(note.text, /Shadow choice/);
    const ref = note.text.match(/@\d+/)?.[0];
    assert.ok(ref);
    await tab.action('click', { target: ref });
    await tab.action('navigate', { url: `${url}?new-document` });
    await tab.reply('snapshot');
    expectToolError(await tab.call('click', { target: ref }), 'ELEMENT_NOT_FOUND');
  });
});

test('Escape, the panel button and a control change cancel picking, and five pointers can be edited', async () => {
  await withHarness({}, async (harness) => {
    const tab = await setup(harness, `${harness.urls.main}/small-viewport.html`);
    const { panel, page } = tab;
    const start = async () => { await clickAt(panel, button); await picking(panel, true); };
    const key = { key: 'Escape', code: 'Escape' };
    await start();
    await page.keys(key);
    await picking(panel, false);
    await start();
    await clickAt(panel, button);
    await picking(panel, false);
    await start();
    await clickAt(panel, hook('panel-give-back'));
    await waitFor(tab.readSpace, (space) => space?.control === 'AGENT_CONTROL', 'Give back during a pick');
    await clickAt(panel, hook('panel-take-over'));
    await waitFor(tab.readSpace, (space) => space?.control === 'USER_CONTROL', 'Take over again');
    await picking(panel, false);
    await page.evaluate(`document.body.innerHTML = '<button style="position:fixed;left:40px;top:70px">Choose</button>'`);
    for (let count = 1; count <= 5; count++) {
      await start();
      await clickAt(page, 'button');
      await pointerCount(panel, count);
    }
    assert.equal(await panel.evaluate(`document.querySelector('${button}').disabled`), true,
      await panel.evaluate(`document.querySelector('${status}')?.textContent`));
    await clickAt(panel, `${row}:first-child button`);
    await pointerCount(panel, 4);
    await start();
    await clickAt(page, 'button');
    await pointerCount(panel, 5);
  });
});
