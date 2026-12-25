import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import { expectToolError, toolResult, waitFor } from './g1-tools.ts';
import { brokerError, center, keyStep, openBrokerPage, openPage } from './g2-tools.ts';
import { withHarness } from './harness.ts';

for (const inFrame of [false, true]) {
  test(`reports Chrome's HTTP sign-in dialog with input targeted at the ${inFrame ? 'frame' : 'top document'}`, async () => {
    await withHarness({}, async (harness) => {
      const url = `${harness.urls.main}/blocked-input.html${inFrame ? '?frame=1' : ''}`;
      const { page, call, spaceId } = await openPage(harness, 'Chrome-blocked input', url);
      const win = inFrame ? 'document.querySelector("iframe").contentWindow' : 'window';
      const target = `${win}.document.querySelector("#key-target")`;

      toolResult(await harness.callTool(0, 'space_handoff', { spaceId, reason: 'Verify tab-modal input' }));
      await page.evaluate(`${target}.focus()`);
      await page.keys({ key: 'a', code: 'KeyA', text: 'a' });
      assert.equal(await page.evaluate(`${target}.value`), 'a');
      await page.evaluate(`${win}.challenge()`);
      await waitFor(async () => {
        await page.evaluate(`${target}.value = 'a'`);
        await page.keys({ key: 'b', code: 'KeyB', text: 'b' });
        return page.evaluate<string>(`${target}.value`);
      }, (value) => value === 'a', 'The real Chrome dialog should block trusted input');

      toolResult(await harness.callTool(0, 'space_resume', { spaceId }));
      const error = expectToolError(await call('press', { keys: 'Q' }), 'INPUT_BLOCKED');
      assert.match(error, /hand off/i);
      assert.match(error, /retry/i);
      assert.doesNotMatch(error, /check.*before retry|\bQ\b/);
      const mouse = expectToolError(await call('click', {
        target: inFrame ? '#frame-press-target' : '#press-target',
      }), 'INPUT_BLOCKED');
      assert.match(mouse, /hand off/i);
      // Only a pointer move went out before the press.
      assert.doesNotMatch(mouse, /check.*before retry/);
      // A press beside the content is not judged.
      const place = await page.evaluate<string>(`(() => {
        const box = ${win}.document.createElement('div');
        box.style = 'position:fixed;left:200px;top:10px;width:100px;height:100px;border:20px solid;transform:rotate(90deg)';
        ${win}.document.body.append(box);
        const { x, y } = ${win}.frameElement?.getBoundingClientRect() ?? { x: 0, y: 0 };
        return [x + ${win === 'window' ? 0 : 2} + 270, y + ${win === 'window' ? 0 : 2} + 20].join();
      })()`);
      toolResult(await call('click', { target: place, force: true }));
      assert.equal(await page.evaluate(`${target}.value`), 'a');

      await page.evaluate(`${win}.document.querySelector('#picker').focus()`);
      toolResult(await call('press', { keys: 'a' }));
    });
  });
}

test.skip('while the browser asks whether a link may open another program, each click tells the Agent to hand off', async () => {
  await withHarness({}, async (harness) => {
    const { page, action, call, reply } = await openPage(harness, 'Phone link', `${harness.urls.main}/results.html`);
    await page.evaluate(`void document.querySelector('main').insertAdjacentHTML('afterbegin', '<a id="phone" href="tel:123">Call us</a> ')`);
    const { clicked } = await action<{ clicked: string }>('click', { target: '#phone' });
    assert.match(clicked, /Call us/);
    // The question opens a moment after the click. Clicks before that still arrive, and are told as such.
    let arrived = 0;
    await waitFor(async () => {
      const { isError } = await reply('click', { target: '#noop' });
      if (!isError) arrived += 1;
      return isError;
    }, Boolean, 'The browser should ask');
    // The shield changes under the resting pointer. The page hears of that, which is no sign that a press arrived.
    for (let count = 0; count < 12; count += 1) {
      assert.match(expectToolError(await call('click', { target: '#noop' }), 'INPUT_BLOCKED'), /hand off/i);
    }
    assert.equal(await page.evaluate('counted'), arrived);
  });
});

test('a click on a scrollbar is no lost click', async (t) => {
  const load = Math.random() < 0.5 ? [1, 2, 3, 4].map(() => spawn(process.execPath, ['-e', 'for(;;);'])) : [];
  t.after(() => load.forEach((each) => each.kill('SIGKILL')));
  await withHarness({}, async (harness) => {
    const { page, action } = await openPage(harness, 'Scrollbars', `${harness.urls.main}/blocked-input.html`);
    await page.evaluate(`void (() => {
      const style = document.createElement('style');
      style.textContent = '::-webkit-scrollbar { width: 20px; height: 20px; background: silver; } ::-webkit-scrollbar-thumb { background: gray; }'
        + '.box { position: fixed; box-sizing: border-box; width: 120px; height: 90px; overflow: scroll; border: 12px solid; } .box > div { width: 400px; height: 400px; }';
      document.head.append(style);
      document.body.style.height = '3000px';
      for (const [id, css] of Object.entries({
        plain: 'left:20px;top:150px', rtl: 'left:180px;top:150px;direction:rtl', scaled: 'left:360px;top:150px;transform:scale(1.5)',
        rotated: 'left:20px;top:320px;transform:rotate(90deg)', zoomed: 'left:120px;top:220px;zoom:1.5',
      })) {
        const box = document.createElement('div');
        Object.assign(box, { id, className: 'box' }).style = css;
        box.append(document.createElement('div'));
        document.body.append(box);
      }
      window.pressed = []; window.sizes = [[Math.round(performance.now()), innerWidth, innerHeight, document.documentElement.clientWidth, outerWidth]];
      addEventListener('resize', () => sizes.push([Math.round(performance.now()), innerWidth, innerHeight, document.documentElement.clientWidth, outerWidth]));
      addEventListener('mousedown', (e) => sizes.push(['down', Math.round(performance.now()), e.clientX, e.clientY, innerWidth, document.documentElement.clientWidth]), true);
      addEventListener('mousedown', ({ target }) => pressed.push(target.id || target.localName), true);
    })()`);
    // First, because Chrome can drop the scroll of a second scrollbar while that of another one is still under way.
    await action('click', { target: `${await page.evaluate<number>('innerWidth') - 10},300` });
    console.log('SIZES', load.length, JSON.stringify(await page.evaluate('sizes')));
    assert.equal(await page.evaluate('pressed.pop()'), 'html');
    await waitFor(() => page.evaluate<number>('scrollY'), (top) => top > 0, 'The page should scroll');
    const places = await page.evaluate<[string, string][]>(`(() => {
      const side = (id) => document.getElementById(id).getBoundingClientRect();
      const [plain, rtl, scaled, rotated, zoomed] = ['plain', 'rtl', 'scaled', 'rotated', 'zoomed'].map(side);
      const middle = ({ x, width }) => x + width / 2;
      const centre = ({ y, height }) => y + height / 2;
      return [
        ['plain', plain.right - 20, centre(plain)], ['plain', middle(plain), plain.bottom - 20], ['rtl', rtl.x + 20, centre(rtl)],
        ['scaled', scaled.right - 30, centre(scaled)], ['rotated', middle(rotated), rotated.bottom - 20], ['zoomed', zoomed.right - 30, centre(zoomed)],
      ].map(([id, x, y]) => [id, x + ',' + y]);
    })()`);
    for (const [id, target] of places) {
      await action('click', { target });
      assert.equal(await page.evaluate('pressed.pop()'), id);
    }
  });
});

test.skip('blocked input after an earlier dispatched key advises checking before retrying', async () => {
  await withHarness({}, async (harness) => {
    const { page, batch } = await openBrokerPage(harness, 'Partly blocked input', `${harness.urls.main}/blocked-input.html`);
    await page.evaluate(`(() => {
      const field = document.querySelector('#key-target');
      field.focus();
      field.addEventListener('keyup', challenge, { once: true });
    })()`);
    const error = brokerError(await batch([
      keyStep('keyDown', 'a'), keyStep('keyUp', 'a'), keyStep('keyDown', 'q', 800), keyStep('keyUp', 'q'),
    ]), 'INPUT_BLOCKED');
    assert.match(error.message, /check.*before retry/i);
    assert.doesNotMatch(error.message, /\bq\b/i);
    assert.equal(await page.evaluate('document.querySelector("#key-target").value'), 'a');
  });
});

test.skip('a render-blocking stylesheet does not turn a delivered click into INPUT_BLOCKED', async () => {
  await withHarness({}, async (harness) => {
    const { page, action } = await openPage(harness, 'Rendering input', `${harness.urls.main}/render-blocked.html`, 'commit');
    await waitFor(() => page.evaluate('Boolean(document.querySelector("#render-target"))'), Boolean, 'The target should be parsed');
    assert.notEqual(await page.evaluate('document.readyState'), 'complete');
    const { x, y } = await center(page, '#render-target');
    await action('click', { target: `${x},${y}` });
    assert.equal(await page.evaluate('document.querySelector("output").value'), 'trusted click through render delay');
  });
});
