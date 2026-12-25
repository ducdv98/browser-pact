import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { openPage } from './g2-tools.ts';
import { withHarness } from './harness.ts';

const setup = `void (() => {
  document.body.insertAdjacentHTML('afterbegin', '<select id="list"><option>One<option>Two<option>Three</select>');
  window.log = [];
  const t0 = performance.now();
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'keydown', 'keyup', 'change', 'pointercancel', 'blur', 'focus'])
    window.addEventListener(type, (e) => log.push([type, e.isTrusted, e.detail ?? '', e.target.id ?? e.target.localName ?? '', Math.round(e.timeStamp - t0), Math.round(performance.now() - t0), e.clientX ?? '', e.key ?? ''].join(' ')), true);
})()`;
const read = `JSON.stringify({ log: window.log, value: document.querySelector('#list').value, active: document.activeElement?.id, open: document.querySelector('#list').matches(':open') })`;
const at = `(() => { const r = document.querySelector('#list').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`;

test('raw input on a list, without a Space', async (t) => {
  await withHarness({}, async (harness) => {
    for (const hold of [0, 300]) {
      const page = await harness.person.open(`${harness.urls.main}/input.html?${hold}`);
      await page.evaluate(setup);
      const p = await page.evaluate<{ x: number; y: number }>(at);
      const mouse = async (type: string, buttons: number) => {
        const start = performance.now();
        await Promise.race([page.command('Input.dispatchMouseEvent', { type, ...p, button: 'left', buttons, clickCount: 1 }), delay(3_000)]);
        t.diagnostic(`hold ${hold} ${type} answered after ${Math.round(performance.now() - start)} ms`);
      };
      await mouse('mousePressed', 1);
      await delay(hold);
      await mouse('mouseReleased', 0);
      await delay(300);
      t.diagnostic(`hold ${hold} after click ${await page.evaluate(read)}`);
      for (const key of [['ArrowDown', 40], ['Enter', 13]] as const) {
        for (const type of ['rawKeyDown', 'keyUp']) await Promise.race([page.command('Input.dispatchKeyEvent', { type, key: key[0], code: key[0], windowsVirtualKeyCode: key[1] }), delay(3_000)]);
        await delay(200);
      }
      t.diagnostic(`hold ${hold} after keys ${await page.evaluate(read)}`);
    }
  });
});

test('the Agent clicks a list', async (t) => {
  await withHarness({}, async (harness) => {
    const { page, call } = await openPage(harness, 'List', `${harness.urls.main}/input.html`);
    await page.evaluate(setup);
    const text = async (tool: string, args: object) => {
      const start = performance.now();
      const result = JSON.stringify(await call(tool, args as never)).slice(0, 500);
      t.diagnostic(`${tool} ${JSON.stringify(args)} ${Math.round(performance.now() - start)} ms ${result}`);
      t.diagnostic(`  page ${await page.evaluate(read)}`);
      await page.evaluate('void (log.length = 0)');
    };
    await text('click', { target: '#list' });
    await text('press', { keys: 'ArrowDown' });
    await text('press', { keys: 'Enter' });
    await text('click', { target: '#agent' });
    await text('click', { target: '#list' });
    await text('click', { target: '#list' });
    await text('select', { target: '#list', values: 'Two' });
    await text('click', { target: '#agent' });
  });
});
