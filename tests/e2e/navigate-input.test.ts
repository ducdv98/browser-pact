import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { InputDocument, InputStep } from '../../shared/protocol.ts';
import { expectToolError, waitFor } from './g1-tools.ts';
import { brokerError, brokerResult, center, keyStep, openBrokerPage, openPage } from './g2-tools.ts';
import { withHarness } from './harness.ts';

test('navigation after a dispatched key stops the batch and never types into the new document', async () => {
  await withHarness({}, async (harness) => {
    const { page, batch } = await openBrokerPage(harness, 'Navigate during input', `${harness.urls.main}/input.html?navigate=1`);
    await page.evaluate('document.querySelector("#editor").focus()');
    const failed = await batch([keyStep('keyDown', 'a'), keyStep('keyUp', 'a'), keyStep('keyDown', 'b', 300), keyStep('keyUp', 'b')]);
    const error = brokerError(failed, 'INPUT_INTERRUPTED');
    assert.equal(error.data?.dispatched, 2);
    assert.match(error.message, /check.*page/i);
    await waitFor(() => page.evaluate('location.pathname'), (path) => path === '/input-next.html', 'Input should navigate');
    assert.deepEqual(await page.evaluate('[sessionStorage.getItem("oldEditor"), document.querySelector("#fresh").value, newKeys]'),
      ['a', '', []]);
  });
});

test('typing refuses a target that redirects focus before input', async () => {
  await withHarness({}, async (harness) => {
    const { page, call } = await openPage(harness, 'Focus moved', `${harness.urls.main}/input.html`);
    const error = expectToolError(await call('type', {
      target: '#move-focus', text: 'private characters', clear: true,
    }), 'ELEMENT_NOT_ACTIONABLE');
    assert.match(error, /focus.*other/i);
    assert.doesNotMatch(error, /private characters/);
    assert.deepEqual(await page.evaluate('[document.activeElement.id, document.querySelector("#other").value, observed.keys]'),
      ['other', '', []]);
  });
});

test('text goes only into the field that was cleared for it', async () => {
  await withHarness({}, async (harness) => {
    const { page, call, action } = await openPage(harness, 'Focus moved by clearing', `${harness.urls.main}/input.html`);
    const values = () => page.evaluate('[document.querySelector("#editor").value, document.querySelector("#other").value]');
    for (const slowly of [false, true]) {
      await page.evaluate(`void (() => {
        const field = document.querySelector('#editor');
        field.value = 'old';
        field.addEventListener('input', () => document.querySelector('#other').focus(), { once: true });
      })()`);
      const error = expectToolError(await call('type', { target: '#editor', text: 'private', clear: true, slowly }), 'INPUT_INTERRUPTED');
      assert.match(error, /focus moved to input#other.*cleared.*check the page/i);
      assert.doesNotMatch(error, /private/);
      assert.deepEqual(await values(), ['', '']);
    }

    // Without a target, the field is the one that has the focus now, not the one of an earlier action.
    await action('type', { target: '#editor', text: 'first' });
    await page.evaluate("void (document.querySelector('#other').value = 'old', document.querySelector('#other').focus())");
    await action('type', { text: 'second', clear: true });
    assert.deepEqual(await values(), ['first', 'second']);

    // The focus can also go to another document.
    await page.evaluate(`new Promise((resolve) => {
      const frame = document.createElement('iframe');
      frame.srcdoc = '<input id="inner" value="old" oninput="parent.document.querySelector(\\'#other\\').focus()">';
      frame.onload = resolve;
      document.querySelector('main').prepend(frame);
    })`);
    const error = expectToolError(await call('type', { target: '#inner', text: 'private', clear: true }), 'INPUT_INTERRUPTED');
    assert.match(error, /cleared/);
    assert.deepEqual(await values(), ['first', 'second']);
  });
});

test('text does not go to the field of another action that clicked in between', async () => {
  await withHarness({}, async (harness) => {
    const { broker, tabId, page } = await openBrokerPage(harness, 'Two fields at once', `${harness.urls.main}/input.html`);
    const send = (typing: string, steps: InputStep[]) => broker.request('input.batch', { tabId, typing, steps, deadlineMs: 8_000 });
    const click = async (typing: string, selector: string) => {
      const point = await center(page, selector);
      brokerResult(await send(typing, [
        { method: 'Input.dispatchMouseEvent', params: { type: 'mousePressed', ...point, button: 'left', buttons: 1, clickCount: 1 } },
        { method: 'Input.dispatchMouseEvent', params: { type: 'mouseReleased', ...point, button: 'left', buttons: 0, clickCount: 1 }, focus: { mark: true } },
      ]));
    };
    const text = (value: string): InputStep[] => [{ method: 'Input.insertText', params: { text: value }, focus: { check: true } }];
    await click('first', '#editor');
    await click('second', '#other');
    const error = brokerError(await send('first', text('aaaa')), 'ELEMENT_NOT_ACTIONABLE');
    assert.match(error.message, /another action.*Nothing was typed/);
    brokerResult(await send('second', text('bbbb')));
    assert.deepEqual(await page.evaluate('[document.querySelector("#editor").value, document.querySelector("#other").value]'), ['', 'bbbb']);
  });
});

/** Notes the trusted input that each document of the tab gets, with the query of its URL. The notes outlive the document. */
const noteInput = `for (const type of ['mousedown', 'click', 'keydown', 'input', 'wheel']) {
  addEventListener(type, (event) => {
    if (event.isTrusted) localStorage.setItem('notes', (localStorage.getItem('notes') ?? '') + location.search + '>' + type + ' ');
  }, true);
}`;

test('an input goes only to the document that its target was found in', async () => {
  await withHarness({}, async (harness) => {
    const url = `${harness.urls.main}/ambiguous.html`;
    const { broker, tabId, page } = await openBrokerPage(harness, 'Input for one document', url);
    await page.command('Page.enable');
    await page.command('Page.addScriptToEvaluateOnNewDocument', { source: noteInput });
    type Tree = { frame: { id: string; loaderId: string }; childFrames?: Tree[] };
    const tree = async () => brokerResult<{ frameTree: Tree }>(await broker.request('cdp', { tabId, method: 'Page.getFrameTree', params: {} })).frameTree;
    const documentOf = ({ frame }: Tree): InputDocument => ({ frameId: frame.id, loaderId: frame.loaderId });
    const press = (point: { x: number; y: number }): InputStep[] => (['mousePressed', 'mouseReleased'] as const).map((type) => (
      { method: 'Input.dispatchMouseEvent', params: { type, ...point, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 } }));
    const batch = (steps: InputStep[], documents?: InputDocument[]) => broker.request('input.batch', { tabId, steps, documents, deadlineMs: 8_000 });
    const notes = () => page.evaluate<string>("localStorage.getItem('notes') ?? ''");
    const load = async (search: string) => {
      await page.evaluate(`void (localStorage.removeItem('notes'), location.href = '/results.html?${search}')`);
      await waitFor(() => page.evaluate('location.search + document.readyState'), (state) => state === `?${search}complete`, 'The page should load');
      return documentOf(await tree());
    };
    const refused = async (steps: InputStep[], documents: InputDocument[]) => {
      const error = brokerError(await batch(steps, documents), 'PAGE_NAVIGATED');
      assert.equal(error.data?.dispatched, 0);
      assert.match(error.message, /Nothing was dispatched/);
    };

    const old = await load('old');
    const click = press(await center(page, '#noop'));
    const keys = [keyStep('keyDown', 'a'), keyStep('keyUp', 'a')];
    brokerResult(await batch(click, [old]));
    // The same document with another URL is still the same.
    await page.evaluate("history.pushState({}, '', '?old-route')");
    brokerResult(await batch(keys, [old]));
    assert.match(await notes(), /\?old>click.*\?old-route>keydown/);

    const next = await load('next');
    for (const steps of [click, keys]) {
      await refused(steps, [old]);
      // A drag has a target at each end.
      await refused(steps, [next, old]);
    }
    assert.equal(await notes(), '');
    brokerResult(await batch(click, [next]));
    // Without a target there is nothing to compare.
    brokerResult(await batch(keys));
    assert.match(await notes(), /\?next>click.*\?next>keydown/);

    // The document of a target in a frame is the frame's own.
    await page.evaluate(`new Promise((resolve) => {
      const frame = document.createElement('iframe');
      frame.src = '/frame.html?name=child';
      frame.style = 'position:fixed;left:0;top:0;width:400px;height:300px;border:0;z-index:9';
      frame.onload = resolve;
      document.body.append(frame);
    })`);
    const [top, inner] = await tree().then((all) => [documentOf(all), documentOf(all.childFrames![0])]);
    const inFrame = press({ x: 60, y: 100 });
    brokerResult(await batch(inFrame, [inner]));
    await page.evaluate("new Promise((resolve) => { const frame = document.querySelector('iframe'); frame.onload = resolve; frame.src += '&again'; })");
    await refused(inFrame, [inner]);
    await refused(inFrame, [{ ...inner, sessionId: 'gone' }]);
    assert.doesNotMatch(await notes(), /again/);
    brokerResult(await batch(inFrame, [top]));
    assert.match(await notes(), /again>click/);
  });
});

test('a call that waits behind one that navigates does nothing on the new page', async () => {
  await withHarness({}, async (harness) => {
    const { page, reply } = await openPage(harness, 'Calls at the same time', `${harness.urls.main}/results.html`);
    await page.command('Page.enable');
    await page.command('Page.addScriptToEvaluateOnNewDocument', { source: noteInput });
    const point = await center(page, '#existing');
    const second: [string, Record<string, unknown>][] = [
      ['click', { target: '#existing' }], ['click', { target: `${point.x},${point.y}` }], ['press', { keys: 'Enter' }],
      ['type', { text: 'ab', slowly: true }], ['type', { target: '#field', text: 'ab', slowly: true }],
      ['drag', { from: '#existing', to: '#status' }], ['scroll', { target: '#existing', dy: 50 }],
    ];
    const frame = `${harness.urls.localhost}/frame.html?name=child`;
    for (let round = 0; round < 3; round += 1) {
      for (const [index, [tool, args]] of second.entries()) {
        const name = `${tool} ${JSON.stringify(args)}, round ${round}`;
        const next = `?new-${round}-${index}`;
        await reply('navigate', { url: `${harness.urls.main}/results.html?old` });
        await page.evaluate(`void (() => {
          localStorage.removeItem('notes');
          document.body.insertAdjacentHTML('beforeend', '<input id="field">');
          document.querySelector('#noop').onclick = () => { location.href = '/results.html${next}'; };
        })()`);
        const [, result] = await Promise.all([reply('click', { target: '#noop' }), reply(tool, args)]);
        await waitFor(() => page.evaluate('location.search + document.readyState'), (state) => state === `${next}complete`, 'The first click should navigate');
        assert.doesNotMatch(await page.evaluate<string>("localStorage.getItem('notes') ?? ''"), /new-/, `${name}: ${JSON.stringify(result.content)}`);
        assert.doesNotMatch(JSON.stringify(result.content), /CDP_ERROR/, name);
      }
      // The document of a frame in another process.
      await page.evaluate(`new Promise((resolve) => {
        const frame = document.createElement('iframe');
        frame.src = ${JSON.stringify(frame)};
        frame.style = 'position:fixed;left:0;top:0;width:500px;height:400px;z-index:9';
        frame.onload = resolve;
        document.body.append(frame);
      })`);
      const child = await harness.person.connectFrame(frame);
      await child.evaluate("void (document.querySelector('#child-choice').onclick = () => { location.search = '?name=child&new'; })");
      const [, inside] = await Promise.all([reply('click', { target: '#child-choice' }), reply('click', { target: '#child-editor' })]);
      const renewed = await waitFor(() => harness.person.connectFrame(`${frame}&new`).catch(() => undefined), Boolean, 'The first click should reload the frame');
      // The script that notes input is not in this process, so the frame says what has the focus.
      assert.equal(await renewed!.evaluate('document.activeElement.localName'), 'body', JSON.stringify(inside.content));
      await waitFor(() => renewed!.evaluate('document.readyState'), (state) => state === 'complete', 'The frame should load');
    }
  });
});

test('after every kind of navigation the Agent can act on the page at once', async () => {
  await withHarness({}, async (harness) => {
    const url = `${harness.urls.main}/results.html`;
    const { page, reply } = await openPage(harness, 'Kinds of navigation', url);
    const button = '<button id="noop">Written</button>';
    const evaluate = (expression: string) => () => reply('evaluate', { expression });
    const kinds: [string, () => Promise<unknown>, string][] = [
      ['commit', () => reply('navigate', { url: `${url}?commit`, waitUntil: 'commit' }), 'location.search === "?commit"'],
      ['load', () => reply('navigate', { url: `${url}?load` }), 'location.search === "?load"'],
      ['reload', () => reply('navigate', { reload: true }), 'location.search === "?load"'],
      ['script URL', evaluate(`void (location.href = "javascript:'${button.replaceAll('"', '')}'")`), 'document.querySelector("#noop").textContent === "Written"'],
      ['blank', evaluate("void (location.href = 'about:blank')"), 'location.href === "about:blank"'],
    ];
    for (const [name, navigate, there] of kinds) {
      await navigate();
      await waitFor(() => page.evaluate(`${there} && document.readyState === 'complete'`).catch(() => false), Boolean, `${name}: the page should come`);
      if (name === 'blank') await page.evaluate(`void (document.body.innerHTML = '${button}')`);
      for (const [tool, args] of [['press', { keys: 'Shift' }], ['click', { target: '#noop' }], ['press', { keys: 'Shift' }]] as const) {
        const result = await reply(tool, args);
        assert.ok(!result.isError, `${name}, ${tool}: ${JSON.stringify(result.content)}`);
      }
    }
    // Right after the commit there is no time to look around.
    for (let round = 0; round < 10; round += 1) {
      await reply('navigate', { url: `${url}?round-${round}`, waitUntil: 'commit' });
      const result = await reply('press', { keys: 'Shift' });
      assert.ok(!result.isError, `Round ${round}: ${JSON.stringify(result.content)}`);
    }
  });
});
