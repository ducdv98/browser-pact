import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { expectToolError, waitFor } from './g1-tools.ts';
import { openPage, textBlock, type ToolReply } from './g2-tools.ts';
import { extensionWorker } from './g3-tools.ts';
import { withHarness } from './harness.ts';
import { dockOn } from './person.ts';

test('action receipts show only relevant redacted requests, navigation, modals, and control state', async () => {
  await withHarness({}, async (harness) => {
    const url = `${harness.urls.main}/results.html`;
    const { page, call, reply, action } = await openPage(harness, 'Order receipts', url);
    assert.match(textBlock(await reply('snapshot')), /- cell "Order 42"/);

    const clicked = performance.now();
    // A cold machine can take some seconds for this. A wait whose questions fail comes back only near its end.
    const click = await reply('click', { target: '#save', waitForText: 'Order saved', waitTimeoutMs: 30_000, snapshot: true });
    assert.ok(performance.now() - clicked < 15_000, 'The receipt should come soon after the text');
    const receiptText = textBlock(click);
    const receipt = JSON.parse(receiptText);
    assert.equal(receiptText, JSON.stringify(receipt), 'The JSON receipt should be compact');
    assert.match(receipt.clicked, /Save order/);
    assert.deepEqual(receipt.requests.map(({ method, url, status, ms }: {
      method: string; url: string; status: number; ms: number;
    }) => ({ method, url, status, timed: Number.isFinite(ms) && ms >= 0 })), [{
      method: 'POST', url: `${harness.urls.main}/order-api?token=…&order=…`, status: 200, timed: true,
    }]);
    assert.doesNotMatch(JSON.stringify(receipt), /private-token|private-fragment|fixture-pixel/);
    assert.equal(receipt.navigated, 'same-document');
    assert.equal(receipt.url, `${url}#saved`);
    assert.equal(receipt.title, 'Order saved');
    assert.match(textBlock(click, 1), /- cell "Order saved"/);

    const unchanged = await action('click', { target: '#noop', requests: false });
    for (const key of ['requests', 'url', 'title', 'navigated']) assert.ok(!(key in unchanged), key);
    const timeout = expectToolError(await call('click', {
      target: '#noop', waitForText: 'Already saved', waitTimeoutMs: 250,
    }), 'TIMEOUT');
    assert.match(timeout, /The action ran/);
    assert.equal(await page.evaluate('counted'), 2);

    const { disabled, note } = await action<{ disabled: boolean; note: string }>('click', { target: '#disabled' });
    assert.equal(disabled, true);
    assert.match(note, /disabled/i);
    const { state } = await action<{ state: { checked: boolean } }>('click', { target: '#notify' });
    assert.equal(state.checked, true);
    assert.equal(await page.evaluate('document.querySelector("#notify").checked'), true);

    const { modal } = await action<{ modal: { name: string; buttons: string[] } }>('click', { target: '#modal' });
    assert.deepEqual(modal, { name: 'Review this order', buttons: ['Confirm order', 'Return to orders'] });
    await action('click', { target: 'text="Return to orders"' });
    assert.equal(await page.evaluate('document.querySelector("dialog").open'), false);

    const covered = expectToolError(await call('click', { target: '#covered' }), 'ELEMENT_NOT_ACTIONABLE');
    assert.match(covered, /^ELEMENT_NOT_ACTIONABLE: The element is covered by .+ at its center\. Close the covering element or pass force:true\.$/);
    assert.match(covered, /covered by [^.]*#cover/);
    await action('click', { target: '#covered', force: true });
    assert.deepEqual(await page.evaluate('coverClicks'), ['cover']);

    await action('select', { target: '#shipping', values: 'Next day' });
    assert.deepEqual(await page.evaluate('selections'), [['input', 'express'], ['change', 'express']]);
    const badSelect = expectToolError(await call('select', { target: '#cover', values: 'express' }), 'ELEMENT_NOT_ACTIONABLE');
    assert.match(badSelect, /is a <div>, not a <select>\. For a custom dropdown, click it, then click the option\./);

    const navigated = await action<{ navigated: boolean; url: string; title: string }>('click', { target: '#finish' });
    assert.equal(navigated.navigated, true);
    assert.equal(navigated.url, `${harness.urls.main}/input-next.html`);
    assert.equal(navigated.title, 'Next input document');
  });
});

test('waitForText waits for visible text that the action brings, also where the same text was before', async () => {
  await withHarness({}, async (harness) => {
    const { page, call, action } = await openPage(harness, 'Text of an action', `${harness.urls.main}/results.html`);
    const onClick = (code: string) => page.evaluate(`void (document.querySelector('#noop').onclick = () => { ${code} })`);
    const appears = (text: string) => action('click', { target: '#noop', waitForText: text });
    const missing = async (text: string) => assert.match(
      expectToolError(await call('click', { target: '#noop', waitForText: text, waitTimeoutMs: 300 }), 'TIMEOUT'), /The action ran/);

    await onClick(`const line = document.querySelector('#existing'); line.textContent = '';
      setTimeout(() => { line.textContent = 'Already saved'; }, 400);`);
    await appears('Already saved');
    // Gone and back before anybody could ask for it.
    await onClick(`const line = document.querySelector('#existing'); line.hidden = true;
      setTimeout(() => { line.hidden = false; }, 20);`);
    await appears('Already saved');
    await onClick('document.querySelector("#existing").title = "changed"');
    await missing('Already saved');

    await onClick('document.querySelector("main").insertAdjacentHTML("beforeend", "<p hidden>Payment taken</p><script>/* Payment taken */</script>")');
    await missing('Payment taken');
    await onClick('document.querySelector("p[hidden]").hidden = false');
    await appears('Payment taken');
    await action('click', { target: '#modal', waitForText: 'Review this order' });
    await action('click', { target: 'text="Return to orders"' });

    await onClick(`const host = document.createElement('div'); host.attachShadow({ mode: 'open' }).innerHTML = '<p>In a <b>shadow</b></p>'; document.body.append(host);`);
    await appears('In a shadow');
    await onClick(`const frame = document.createElement('iframe'); frame.srcdoc = '<p>In a frame</p>'; document.body.append(frame);`);
    await appears('In a frame');

    // A new page has none of the old text.
    await page.evaluate('fetch("/input-next.html").then((page) => page.text()).then((html) => { document.querySelector("#existing").textContent = new DOMParser().parseFromString(html, "text/html").querySelector("h1").textContent; })');
    const heading = await page.evaluate<string>('document.querySelector("#existing").textContent');
    assert.ok(heading);
    const { navigated } = await action<{ navigated: boolean }>('click', { target: '#finish', waitForText: heading });
    assert.equal(navigated, true);
  });
});

test('waitForText notices old text that goes for a moment, also in a shadow root or iframe, and stops when the call ends', { timeout: 90_000 }, async () => {
  await withHarness({}, async (harness) => {
    const { page, call, action } = await openPage(harness, 'Old text for a moment', `${harness.urls.main}/results.html`);
    const worker = await extensionWorker(harness);
    await worker.evaluate(`{
      const send = chrome.debugger.sendCommand.bind(chrome.debugger);
      globalThis.asked = [];
      chrome.debugger.sendCommand = (target, method, params) => {
        if (method === 'Runtime.callFunctionOn') asked.push(params.functionDeclaration);
        return send(target, method, params);
      };
    }`);
    await page.evaluate(`void (() => {
      document.querySelector('main').insertAdjacentHTML('beforeend', '<p id="split">Held <b>in\\n two</b> parts</p>');
      const host = document.createElement('div');
      host.id = 'host';
      host.attachShadow({ mode: 'open' }).innerHTML = '<p>Held in a shadow</p>';
      const frame = document.createElement('iframe');
      frame.id = 'frame';
      frame.srcdoc = '<p>Held in a frame</p>';
      document.body.append(host, frame);
      document.querySelector('#noop').onclick = () => { const gone = document.querySelector(window.goes); if (gone) { gone.hidden = true; setTimeout(() => { gone.hidden = false; }, 20); } };
    })()`);
    await waitFor(() => page.evaluate("document.querySelector('#frame').contentDocument.body?.textContent"), (text) => text === 'Held in a frame', 'The frame should load');
    for (const [goes, text] of [['#split', 'Held in two parts'], ['#host', 'Held in a shadow'], ['#frame', 'Held in a frame']]) {
      await page.evaluate(`void (window.goes = ${JSON.stringify(goes)})`);
      await action('click', { target: '#noop', waitForText: text });
      await page.evaluate("void (window.goes = 'nothing')");
      assert.match(expectToolError(await call('click', { target: '#noop', waitForText: text, waitTimeoutMs: 300 }), 'TIMEOUT'), /The action ran/);
    }
    await waitFor(() => worker.evaluate<string[]>('asked'), (asked) => asked.filter((code) => /\.forget\(/.test(code)).length === 6,
      'Each call should end its wait in the page, also after an error');
  });
});

test('a receipt waits for a page that reacts, and what opens later is told with the next result', async () => {
  await withHarness({}, async (harness) => {
    const { page, tabId, call, reply, action, readSpace } = await openPage(harness, 'Late reactions', `${harness.urls.main}/results.html`);
    const late = (from: number, result: Awaited<ReturnType<typeof reply>>) => (result.content as { type: string; text?: string }[]).slice(from)
      .flatMap(({ text }) => /^The page did more after the result of your last action: (.*)$/.exec(text ?? '')?.[1] ?? [])
      .map((text) => JSON.parse(text));
    const expected = { name: 'Review this order', buttons: ['Confirm order', 'Return to orders'] };
    const onClick = (code: string) => page.evaluate(`void (document.querySelector('#noop').onclick = () => {
      const dialog = document.querySelector('dialog');
      ${code}
    })`);
    const close = () => page.evaluate("document.querySelector('dialog').close()");
    /** What a page does on its own once the Agent has the receipt. */
    const later = () => page.command('Runtime.evaluate', { expression: 'later()', userGesture: true });

    // The page measures how long after the click it does what the receipt should tell.
    await page.evaluate(`void (() => {
      addEventListener('click', () => { window.clickedAt = performance.now(); window.tookMs = null; }, true);
      window.done = () => { window.tookMs = performance.now() - clickedAt; };
      const { showModal } = HTMLDialogElement.prototype;
      HTMLDialogElement.prototype.showModal = function () { showModal.call(this); done(); };
    })()`);
    /** Clicks until the page did it in time. A busy machine can wake the page's timer when no receipt has to wait any more. */
    const inTime = async <T>(target: string, limitMs: number, reset: () => Promise<unknown>) => {
      for (let attempt = 1; ; attempt += 1) {
        await page.evaluate('void (window.tookMs = null)');
        const receipt = await action<T & object>('click', { target });
        const ms = await waitFor(() => page.evaluate<number | null>('tookMs'), (value) => value !== null, 'The page should react');
        await reset();
        if (ms! < limitMs) return receipt;
        assert.ok(attempt < 10, `The page never did it within ${limitMs} ms after ${target}; last: ${ms} ms`);
      }
    };
    const modalAfter = async (target: string) => (await inTime<{ modal: object }>(target, 90, close)).modal;

    // The page shows that it is working on the click, so the receipt waits for the modal.
    await onClick("document.querySelector('#status').textContent = 'Working' + Math.random(); setTimeout(() => dialog.showModal(), 60);");
    assert.deepEqual(await modalAfter('#noop'), expected);
    // Changes inside a component cannot be seen from outside, so it gets the same time.
    await page.evaluate(`(() => {
      customElements.define('x-review', class extends HTMLElement {
        connectedCallback() { this.attachShadow({ mode: 'open' }).innerHTML = '<button>Open review</button>'; }
      });
      document.querySelector('main').prepend(document.createElement('x-review'));
      document.querySelector('x-review').onclick = () => setTimeout(() => document.querySelector('dialog').showModal(), 60);
    })()`);
    for (const target of ['x-review', 'text="Open review"']) assert.deepEqual(await modalAfter(target), expected, target);
    // A frame can open a modal in the page around it.
    await page.evaluate(`new Promise((resolve) => {
      const frame = document.createElement('iframe');
      frame.srcdoc = '<button onclick="parent.postMessage(1)">Ask the page</button>';
      frame.onload = resolve;
      onmessage = () => {
        clickedAt = performance.now();
        setTimeout(() => document.querySelector('dialog').showModal(), 60);
      };
      document.querySelector('main').prepend(frame);
    })`);
    assert.deepEqual(await modalAfter('text="Ask the page"'), expected);
    // A control that did not change its state yet gets time to do so.
    const collapse = () => page.evaluate("document.querySelector('#noop').setAttribute('aria-expanded', 'false')");
    await collapse();
    await onClick("setTimeout(() => { document.querySelector('#noop').setAttribute('aria-expanded', 'true'); done(); }, 30);");
    assert.deepEqual((await inTime<{ state: object }>('#noop', 50, collapse)).state, { expanded: true });
    await page.evaluate("document.querySelector('#noop').removeAttribute('aria-expanded')");

    // Nothing shows that this modal is coming. Every kind of result tells it, once.
    const isOpen = () => page.evaluate<boolean>("document.querySelector('dialog').open");
    for (const next of [
      () => reply('evaluate', { expression: '1 + 1' }), () => reply('snapshot'), () => reply('screenshot'),
      () => reply('press', { keys: 'Shift' }), () => harness.callToolReply(0, 'browser_click', { tabId, target: '#finish', button: 'left', clickCount: 1 }),
    ]) {
      await onClick('window.later = () => dialog.showModal();');
      const first = await reply('click', { target: '#noop' });
      assert.equal(JSON.parse(textBlock(first)).modal, undefined);
      assert.deepEqual(late(0, first), []);
      await later();
      assert.equal(await isOpen(), true);
      assert.deepEqual(late(1, await next()), [{ modal: expected }], String(next));
      assert.deepEqual(late(0, await reply('evaluate', { expression: '1 + 1' })), [], String(next));
      await close();
    }
    // The same holds for a tab and a request. A request long after the action has nothing to do with it.
    await onClick("window.later = () => { window.open('/input-next.html'); fetch('/wait-api'); };");
    await action('click', { target: '#noop' });
    await delay(150);
    await later();
    const opened = `${harness.urls.main}/input-next.html`;
    await waitFor(readSpace, (space) => space?.tabs.some(({ url }) => url === opened) === true, 'The new tab should join the Space');
    const [{ popups, ...rest }] = late(1, await reply('evaluate', { expression: '1 + 1' }));
    assert.deepEqual([popups.map(({ url }: { url: string }) => url), rest], [[opened], {}]);
    await harness.callTool(0, 'browser_tabs', { action: 'activate', tabId });
    // A modal that was open before the action is no news.
    await page.evaluate("document.querySelector('dialog').showModal()");
    const inside = await reply('click', { target: 'text="Confirm order"' });
    assert.equal(JSON.parse(textBlock(inside)).modal, undefined);
    assert.deepEqual(late(0, inside), []);

    // A page with an open JavaScript dialog answers nothing, so the Agent hears of it instead of waiting.
    await onClick("window.later = () => { setTimeout(() => alert('Order is late')); };");
    await action('click', { target: '#noop' });
    await later();
    await waitFor(() => action<{ events: object[] }>('events', { methodPrefix: 'Page.javascriptDialogOpening' }), ({ events }) => events.length > 0,
      'The dialog should open');
    assert.match(expectToolError(await call('snapshot'), 'ELEMENT_NOT_ACTIONABLE'), /alert.*Order is late.*browser_dialog/);
    await action('dialog', { accept: true });
    assert.match(textBlock(await reply('snapshot')), /Order results/);

    // A page reached through the history is still a page the action went to.
    await action('click', { target: '#finish' });
    await page.evaluate("document.body.insertAdjacentHTML('afterbegin', '<button id=back onclick=\"history.back()\">Back</button>')");
    const back = await action<{ navigated: boolean; title: string }>('click', { target: '#back' });
    assert.deepEqual([back.navigated, back.title], [true, 'Order results']);
  });
});

/** What a result tells about the page beyond the tool's own work. */
function lateNews(result: ToolReply) {
  return (result.content as { type: string; text?: string }[])
    .flatMap(({ text }) => /^The page did more after the result of your last action: (.*)$/.exec(text ?? '')?.[1] ?? [])
    .map((text) => JSON.parse(text));
}

/** Navigations that a tool of the Agent or the page can have made. */
function eitherNews(result: ToolReply) {
  return (result.content as { type: string; text?: string }[])
    .flatMap(({ text }) => {
      const [, tool, news] = /^The page navigated after (browser_\w+) began, because of that tool or by itself: (.*)$/.exec(text ?? '') ?? [];
      return news ? [{ tool, ...JSON.parse(news) }] : [];
    });
}

test('a page can neither hold a tool through its timers nor notice what watches it', async () => {
  await withHarness({}, async (harness) => {
    const { page, reply, action } = await openPage(harness, 'Hostile timers', `${harness.urls.main}/results.html`);
    const quick = async <T>(name: string, run: () => Promise<T>) => {
      const start = performance.now();
      const result = await run();
      const ms = Math.round(performance.now() - start);
      assert.ok(ms < 5_000, `${name} took ${ms} ms`);
      return result;
    };
    const onClick = (code: string) => page.evaluate(`void (document.querySelector('#noop').onclick = () => { ${code} })`);
    await page.evaluate(`void (() => {
      window.noticed = [];
      const observer = MutationObserver;
      window.MutationObserver = function (...args) { noticed.push('MutationObserver'); return new observer(...args); };
      const listen = EventTarget.prototype.addEventListener;
      EventTarget.prototype.addEventListener = function (type, ...args) { noticed.push(type); return listen.call(this, type, ...args); };
    })()`);

    // Timer numbers are shared by everything that runs in the page, so clearing them all must not matter.
    await onClick(`document.title = 'Cleared'; setTimeout(() => {
      const last = setTimeout(() => {});
      for (let id = 0; id <= last; id += 1) { clearTimeout(id); cancelAnimationFrame(id); }
    }, 30)`);
    assert.equal((await quick('A click with cleared timers', () => action<{ title: string }>('click', { target: '#noop' }))).title, 'Cleared');

    await page.evaluate(`void (window.setTimeout = window.requestAnimationFrame = () => 0, scheduler.postTask = () => new Promise(() => {}))`);
    await onClick("document.title = 'Replaced'; document.querySelector('dialog').showModal();");
    const receipt = await quick('A click with replaced timers', () => action<{ title: string; modal: object }>('click', { target: '#noop' }));
    assert.deepEqual([receipt.title, receipt.modal], ['Replaced', { name: 'Review this order', buttons: ['Confirm order', 'Return to orders'] }]);
    await page.evaluate("document.querySelector('dialog').close()");
    await quick('A screenshot', () => reply('screenshot'));
    assert.deepEqual(await page.evaluate('noticed'), []);
    // These wait for a drawn frame in the page's own world, so only the deadline outside the page ends them.
    await quick('Emulation', () => action('emulate', { colorScheme: 'dark' }));
    const scroll = await quick('A scroll', () => reply('scroll', { target: '#noop', dy: 100 }));
    assert.match((scroll.content as { text: string }[])[0].text, /^TIMEOUT: The wheel was turned/);
  });
});

test('an action on a page that stops answering ends in time and says what is not known', async () => {
  await withHarness({}, async (harness) => {
    const { page, action, call } = await openPage(harness, 'Busy page', `${harness.urls.main}/results.html`);
    await page.evaluate(`void (document.querySelector('#noop').onclick = () => {
      document.title = 'Working';
      // The receipt waits for the request, so the page blocks after the click has ended and before the receipt is out.
      void fetch('/wait-api?ms=500').then(() => { const end = Date.now() + 9_000; while (Date.now() < end); document.title = 'Done'; });
    })`);
    const start = performance.now();
    const receipt = await action<{ clicked: string; note: string }>('click', { target: '#noop', snapshot: false });
    const ms = performance.now() - start;
    assert.ok(ms < 8_000, `The receipt took ${Math.round(ms)} ms`);
    assert.match(receipt.clicked, /#noop/);
    assert.match(receipt.note, /The action ran, but the page has not answered since/);
    for (const key of ['title', 'url', 'state']) assert.ok(!(key in receipt), key);
    await waitFor(() => page.evaluate('document.title'), (title) => title === 'Done', 'The page should answer again');
    assert.equal((await action<{ title: string }>('click', { target: '#existing' })).title, 'Done');
    assert.equal(typeof await call('evaluate', { expression: '1 + 1' }), 'number');
  });
});

test('a navigation that starts after the receipt is told with the next result', async () => {
  await withHarness({}, async (harness) => {
    const url = `${harness.urls.main}/results.html`;
    const { page, call, reply, action } = await openPage(harness, 'Late navigation', url);
    const next = { navigated: true, url: `${harness.urls.main}/input-next.html`, title: 'Next input document' };
    const onClick = (code: string) => page.evaluate(`void (document.querySelector('#noop').onclick = () => { ${code} })`);
    const news = (result: ToolReply) => lateNews(result).map(({ requests: _requests, ...rest }) => rest);

    for (const tool of [() => reply('evaluate', { expression: '1 + 1' }), () => reply('snapshot'), () => reply('press', { keys: 'Shift' })]) {
      await onClick("window.later = () => { location.href = '/input-next.html'; }");
      assert.equal((await action<{ navigated?: boolean }>('click', { target: '#noop' })).navigated, undefined);
      await page.evaluate('later()');
      await waitFor(() => page.evaluate('document.title'), (title) => title === next.title, 'The page should navigate');
      assert.deepEqual(news(await tool()), [next], String(tool));
      assert.deepEqual(news(await reply('evaluate', { expression: '1 + 1' })), [], String(tool));
      await action('navigate', { url });
    }
    await onClick("window.later = () => { history.pushState({}, '', '/results.html#details'); document.title = 'Details'; }");
    await action('click', { target: '#noop' });
    await page.evaluate('later()');
    // Time for the news to get from Chrome to the MCP server.
    await delay(500);
    assert.deepEqual(news(await reply('evaluate', { expression: '1 + 1' })), [{ navigated: 'same-document', url: `${url}#details`, title: 'Details' }]);

    // A tool that is at work when its page or frame goes away says so. A stale number of its own is still Chrome's error.
    await action('navigate', { url });
    const leave = async (code: string, frameId?: string) => {
      const pending = call('evaluate', { expression: 'window.asked = true, new Promise(() => {})', awaitPromise: true, frameId });
      await waitFor(() => page.evaluate('(document.querySelector("iframe")?.contentWindow ?? window).asked'), Boolean, 'The evaluation should start');
      await page.evaluate(code);
      return expectToolError(await pending, 'PAGE_NAVIGATED');
    };
    await leave("void (location.href = '/input-next.html')");
    await waitFor(() => page.evaluate('document.title'), (title) => title === next.title, 'The page should navigate');
    await page.evaluate(`new Promise((resolve) => {
      const frame = document.createElement('iframe');
      frame.src = '/frame.html';
      frame.onload = resolve;
      document.body.append(frame);
    })`);
    const { frames } = await action<{ frames: { frameId: string; parentFrameId?: string }[] }>('frames');
    await leave("void (document.querySelector('iframe').src = '/input-next.html')", frames.find(({ parentFrameId }) => parentFrameId)!.frameId);
    expectToolError(await call('cdp', { method: 'Runtime.evaluate', params: { expression: '1', contextId: 987_654 } }), 'CDP_ERROR');

    // The next action can come at any moment of the change of pages. It never fails with Chrome's own words.
    for (let ms = 10; ms <= 150; ms += 10) {
      await action('navigate', { url });
      await onClick(`setTimeout(() => { location.href = '/input-next.html'; }, ${ms})`);
      const replies = [await reply('click', { target: '#noop' }), await reply('click', { target: '#existing' }), await reply('evaluate', { expression: '1 + 1' })];
      const texts = replies.map(({ content }) => JSON.stringify(content));
      assert.doesNotMatch(texts.join(), /CDP_ERROR|find context/, `${ms} ms`);
      await waitFor(() => page.evaluate('document.title'), (title) => title === next.title, 'The page should navigate');
      replies.push(await reply('evaluate', { expression: '1 + 1' }));
      const told = replies.some((result) => {
        if ([...lateNews(result), ...eitherNews(result)].some(({ navigated }) => navigated === true)) return true;
        const first = (result.content as { text?: string }[])[0]?.text ?? '';
        if (result.isError) return first.startsWith('PAGE_NAVIGATED:');
        return first.startsWith('{') && JSON.parse(first).navigated === true;
      });
      assert.ok(told, `${ms} ms: ${JSON.stringify(replies.map(({ content }) => content))}`);
    }
  });
});

test('a navigation that a tool of the Agent may have made is not told as something the page did', async () => {
  await withHarness({}, async (harness) => {
    const url = `${harness.urls.main}/results.html`;
    const { page, reply, action } = await openPage(harness, 'Own navigation', url);
    const next = { navigated: true, url: `${harness.urls.main}/input-next.html`, title: 'Next input document' };
    const push = (hash: string) => `void history.pushState({}, '', '#${hash}')`;
    const leave = "void (location.href = '/input-next.html')";
    const route = (hash: string) => ({ navigated: 'same-document', url: `${url}#${hash}`, title: 'Order results' });
    // A script needs longer to start than a receipt looks ahead, so it may come too late to be told of.
    const tools: [string, Record<string, unknown>, { url: string }, boolean?][] = [
      ['evaluate', { expression: push('evaluate') }, route('evaluate')],
      ['cdp', { method: 'Runtime.evaluate', params: { expression: push('cdp') } }, route('cdp')],
      ['run', { script: `await evaluate(${JSON.stringify(push('run'))})` }, route('run'), true],
      ['evaluate', { expression: leave }, next],
      ['cdp', { method: 'Page.navigate', params: { url: next.url } }, next],
      ['run', { script: `await evaluate(${JSON.stringify(leave)})` }, next, true],
      // The browser takes up these only after the tool has ended.
      ['evaluate', { expression: 'void history.back()' }, { navigated: 'same-document', url, title: 'Order results' }],
      ['evaluate', { expression: "void setTimeout(() => { location.href = '/input-next.html'; }, 20)" }, next],
    ];
    for (const [tool, args, expected, late] of tools) {
      const name = `${tool} ${JSON.stringify(args)}`;
      // Only what comes within 100 ms of the receipt is told, which a busy machine can miss.
      let told: object[] = [];
      for (let attempt = 0; attempt < (late ? 1 : 10) && !told.length; attempt += 1) {
        await action('navigate', { url });
        if (JSON.stringify(args).includes('back')) await page.evaluate("history.pushState({}, '', '#there')");
        await action('click', { target: '#existing' });
        const results = [await reply(tool, args)];
        assert.doesNotMatch(JSON.stringify(results), /SCRIPT_ERROR/);
        await waitFor(() => page.evaluate('location.href'), (href) => href === expected.url, `The page should navigate after ${name}`);
        results.push(await reply('evaluate', { expression: '1 + 1' }), await reply('evaluate', { expression: '1 + 1' }));
        assert.deepEqual(results.map((result) => lateNews(result).filter((news) => 'navigated' in news)), [[], [], []], name);
        told = results.flatMap(eitherNews);
      }
      // It is told once, without a claim about who did it.
      if (!late || told.length) assert.deepEqual(told, [{ tool: `browser_${tool === 'run' ? 'evaluate' : tool}`, ...expected }], name);
    }

    // What the page did before the tool is still told as its own.
    await action('navigate', { url });
    await page.evaluate("void (document.querySelector('#noop').onclick = () => { window.later = () => history.pushState({}, '', '#page'); })");
    await action('click', { target: '#noop' });
    await page.evaluate('later()');
    await delay(300);
    const both = await reply('evaluate', { expression: push('mine') });
    assert.deepEqual(lateNews(both), [{ navigated: 'same-document', url: `${url}#page` }]);
  });
});

test('a click on a link that opens another program is told as sent and leaves nothing behind', async () => {
  await withHarness({}, async (harness) => {
    const { page, reply, action } = await openPage(harness, 'Mail link', `${harness.urls.main}/results.html`);
    await page.evaluate(`void (() => {
      document.querySelector('main').insertAdjacentHTML('afterbegin', '<a id="mail" href="mailto:a@example.invalid">Write to us</a> ');
      window.mails = 0;
      document.querySelector('#mail').addEventListener('click', () => { mails += 1; });
      document.querySelector('#noop').onclick = () => { mails += 1; location.href = 'mailto:a@example.invalid'; };
    })()`);
    for (let count = 1; count <= 10; count += 1) {
      const { clicked } = await action<{ clicked: string }>('click', { target: count % 2 ? '#mail' : '#noop' });
      assert.match(clicked, count % 2 ? /Write to us/ : /Count only/);
      assert.equal(await page.evaluate('mails'), count);
    }
    // Long after the click, nothing has to do with it any more.
    await delay(1_500);
    await reply('evaluate', { expression: '1 + 1' });
    await page.evaluate("history.pushState({}, '', '#much-later')");
    // Time for the news to get from Chrome to the MCP server.
    await delay(500);
    const result = await reply('evaluate', { expression: '1 + 1' });
    assert.deepEqual([...lateNews(result), ...eitherNews(result)], []);
  });
});

test('a frame that goes away does not make a tool on the page around it fail', async () => {
  await withHarness({}, async (harness) => {
    const { page, reply } = await openPage(harness, 'Restless frame', `${harness.urls.main}/results.html`);
    for (const host of [harness.urls.main, harness.urls.localhost]) {
      await page.evaluate(`void (() => {
        document.querySelector('iframe')?.remove();
        clearInterval(window.restless);
        const frame = document.createElement('iframe');
        const load = () => { frame.src = ${JSON.stringify(`${host}/frame.html?name=ad`)} + Math.random(); };
        load();
        document.body.append(frame);
        window.restless = setInterval(load, 100);
      })()`);
      for (let round = 0; round < 5; round += 1) {
        for (const [tool, args] of [
          ['click', { target: '#noop' }], ['click', { target: 'text=Count only' }], ['press', { keys: 'Shift' }], ['snapshot', {}],
        ] as const) {
          const result = await reply(tool, args);
          assert.ok(!result.isError, `${tool}, round ${round}: ${JSON.stringify(result.content)}`);
        }
      }
      // A target that is nowhere is still said to be nowhere, or in a frame that has just gone.
      assert.match(JSON.stringify((await reply('click', { target: '#nowhere' })).content), /ELEMENT_NOT_FOUND|PAGE_NAVIGATED/);
    }
  });
});

test('a frame that moves to another process during the search gives no element of an earlier search', async () => {
  await withHarness({}, async (harness) => {
    const { page, reply, tabId } = await openPage(harness, 'Moving frame', `${harness.urls.main}/results.html`);
    for (let count = 0; count < 3; count += 1) await reply('click', { target: '#noop' });
    // The page's list of frames has the frame while it is still empty, and comes when it has its document in the other process.
    const worker = await extensionWorker(harness);
    await worker.evaluate(`{
      globalThis.held = 0;
      const moved = Promise.withResolvers();
      chrome.debugger.onEvent.addListener((source, method) => {
        if (source.tabId === ${tabId} && source.sessionId && method === 'Page.frameNavigated') moved.resolve();
      });
      const send = chrome.debugger.sendCommand.bind(chrome.debugger);
      chrome.debugger.sendCommand = async (target, method, params) => {
        const result = await send(target, method, params);
        if (method === 'Page.getFrameTree' && !target.sessionId && result.frameTree.childFrames) {
          held += 1;
          await moved.promise;
        }
        return result;
      };
    }`);
    await page.evaluate(`void (() => {
      const frame = document.createElement('iframe');
      frame.src = ${JSON.stringify(`${harness.urls.localhost}/wait-api?ms=600`)};
      document.body.append(frame);
    })()`);
    // The numbers of objects are the same in both processes, so one of the frame's names an old one of the page's.
    const result = await reply('click', { target: '#notify' });
    assert.equal(await worker.evaluate('held'), 1);
    assert.ok(!result.isError, JSON.stringify(result.content));
    assert.deepEqual(await page.evaluate("[document.querySelector('#notify').checked, counted]"), [true, 3]);
  });
});

test('a click on a native list opens it, and the page gets one click', async () => {
  await withHarness({}, async (harness) => {
    const { page, action } = await openPage(harness, 'Native list', `${harness.urls.main}/results.html`);
    await page.evaluate(`{
      document.querySelector('main').insertAdjacentHTML('afterbegin', '<select id="list"><option>One<option>Two</select>');
      window.clicks = 0;
      document.querySelector('#list').addEventListener('click', () => { clicks += 1; });
    }`);
    for (let count = 1; count <= 3; count += 1) {
      assert.match((await action<{ clicked: string }>('click', { target: '#list' })).clicked, /select#list/);
      assert.equal(await page.evaluate('clicks'), count);
      // Another click closes the list again.
      await action('click', { target: '#noop' });
    }
    assert.equal(await page.evaluate('counted'), 3);
    assert.deepEqual(await action('select', { target: '#list', values: 'Two' }), { selected: ['Two'] });
    assert.equal(await page.evaluate("document.querySelector('#list').value"), 'Two');
  });
});

test('a tab of the Agent is not told as opened by the page', async () => {
  await withHarness({}, async (harness) => {
    const { page, spaceId, reply, action, readSpace } = await openPage(harness, 'Whose tab', `${harness.urls.main}/results.html`);
    await action('click', { target: '#noop' });
    await page.command('Runtime.evaluate', { expression: "void window.open('/input-next.html?page')", userGesture: true });
    await harness.callTool(0, 'browser_tabs', { action: 'new', spaceId, url: `${harness.urls.main}/results.html?agent` });
    await waitFor(readSpace, (space) => ['/input-next.html?page', '/results.html?agent'].every((path) => space?.tabs.some(({ url }) => url === harness.urls.main + path)),
      'Both tabs should join the Space');
    // The page is behind two other tabs now. If it takes over a second to answer, the news comes with a later result.
    const news: ReturnType<typeof lateNews> = [];
    await waitFor(async () => {
      news.push(...lateNews(await reply('evaluate', { expression: '1 + 1' })));
      return news.length;
    }, (count) => count > 0, 'The Agent should hear of the tab that the page opened');
    news.push(...lateNews(await reply('evaluate', { expression: '1 + 1' })));
    assert.deepEqual(news.map(({ popups }) => popups.map(({ url }: { url: string }) => url)), [[`${harness.urls.main}/input-next.html?page`]]);
  });
});

test('a receipt keeps a password out and gives a checked state only for what can be checked', async () => {
  await withHarness({}, async (harness) => {
    const { page, action } = await openPage(harness, 'Password receipts', `${harness.urls.main}/results.html`);
    for (const ms of [undefined, 0, 20, 60]) {
      for (const target of ['#secret', undefined]) {
        // Before the text comes, some pages show the field as text to keep a browser from filling it in.
        await page.evaluate(`void (() => {
          document.querySelector('#secret')?.remove();
          document.querySelector('main').insertAdjacentHTML('afterbegin', '<input id="secret" type="text">');
          const field = document.querySelector('#secret');
          field.onclick = () => { field.type = 'password'; };
          const show = () => { field.type = 'text'; };
          field.onkeydown = ({ key }) => { if (key === 'Enter') ${ms === undefined ? 'show()' : `setTimeout(show, ${ms})`}; };
          ${target ? '' : "field.type = 'password'; field.focus();"}
        })()`);
        const receipt = await action('type', { target, text: 'hunter2', submit: true });
        assert.equal(await page.evaluate("document.querySelector('#secret').value"), 'hunter2');
        assert.deepEqual(Object.keys(receipt), ['typed'], `${ms} ms, ${target}: ${JSON.stringify(receipt)}`);
      }
    }
    await page.evaluate("document.querySelector('#secret').outerHTML = '<input id=plain>'");
    assert.deepEqual(await action('type', { target: '#plain', text: 'Ada' }), { typed: 3, value: 'Ada' });
    assert.deepEqual(await action('type', { text: ' L' }), { typed: 2, value: 'Ada L' });
    assert.ok(!('state' in await action('click', { target: '#noop' })));
  });
});

test('waits require every condition across frames and end when the Person takes over', async () => {
  await withHarness({}, async (harness) => {
    const frame = `${harness.urls.localhost}/frame.html?name=wait-child`;
    const { page, call, action } = await openPage(harness, 'Changing waits',
      `${harness.urls.main}/waits.html?${new URLSearchParams({ frame })}`);

    const start = performance.now();
    const pending = call('wait', {
      selector: '#wait-child-editor', state: 'visible', text: 'wait-child frame heading',
      textGone: 'Working on order', urlIncludes: '/waits.html', function: 'Promise.resolve(window.working === false)',
      load: true, networkIdleMs: 160, delayMs: 650, timeoutMs: 4_000,
    });
    await page.evaluate('void update()');
    const result = await pending;
    if (typeof result === 'string') throw new Error(result);
    assert.ok(performance.now() - start >= 650);
    assert.equal(await page.evaluate('document.querySelector("#ready").hidden'), false);

    const timeout = expectToolError(await call('wait', { selector: '#never-appears', load: true, timeoutMs: 250 }), 'TIMEOUT');
    assert.match(timeout, /#never-appears/);
    await action('hover', { target: '#hover' });
    assert.equal(await page.evaluate('document.querySelector("#hovered").hidden'), false);
    const scrolled = await action<{ scrolled: boolean; moved: { element: string; dx: number; dy: number }[] }>(
      'scroll', { target: '#scroll', dy: 200 });
    const position = await page.evaluate<{ top: number }>(`(() => {
      const scroller = document.querySelector('#scroll');
      return { top: scroller.scrollTop, page: scrollY, box: scroller.getBoundingClientRect().toJSON(), height: innerHeight };
    })()`);
    assert.ok(position.top > 0, `The scroller should move: ${JSON.stringify({ scrolled, position })}`);
    assert.deepEqual([scrolled.scrolled, scrolled.moved], [true, [{ element: 'div#scroll', dx: 0, dy: position.top }]]);

    // The page takes the wheel and scrolls itself, so the target stays where it is.
    await page.evaluate(`(() => {
      scrollTo(0, 0);
      document.querySelector('#scroll').addEventListener('wheel', (event) => {
        event.preventDefault();
        scrollBy(0, 40);
      }, { passive: false, once: true });
    })()`);
    const astray = await action<typeof scrolled>('scroll', { target: '#scroll', dy: 200 });
    assert.deepEqual([astray.scrolled, astray.moved], [false, [{ element: 'page', dx: 0, dy: 40 }]]);
    // With no room left in the box, the wheel moves the page, which is what a Person would get.
    await page.evaluate("scrollTo(0, 0), document.querySelector('#scroll').scrollTop = 10_000");
    const chained = await action<typeof scrolled>('scroll', { target: '#scroll', dy: 100 });
    assert.deepEqual([chained.scrolled, chained.moved.map(({ element }) => element)], [true, ['page']]);
    await page.evaluate('scrollTo(0, 0)');
    // In a cross-site iframe the wheel moves the frame, or the page around it when the frame has no room.
    const outside = await action<typeof scrolled>('scroll', { target: '#wait-child-choice', dy: 30 });
    assert.deepEqual([outside.scrolled, outside.moved], [true, [{ element: 'page', dx: 0, dy: 30 }]]);
    const child = await harness.person.connectFrame(frame);
    await child.evaluate("void (document.body.style.minHeight = '900px')");
    const inside = await action<typeof scrolled>('scroll', { target: '#wait-child-choice', dy: 30 });
    assert.deepEqual([inside.scrolled, inside.moved], [true, [{ element: 'frame', dx: 0, dy: 30 }]]);
    // On a small screen the frame is under the viewport centre. With room of its own it would take the next wheel.
    await child.evaluate("void (document.body.style.minHeight = '')");
    await page.evaluate('scrollTo(0, 0)');
    const whole = await action<typeof scrolled>('scroll', { dy: 100 });
    assert.deepEqual([whole.scrolled, whole.moved], [true, [{ element: 'page', dx: 0, dy: 100 }]]);
    await page.evaluate('scrollTo(0, 0)');

    // Coordinates and the viewport centre reach the box under them, not only the page.
    const middle = await page.evaluate<string>(`(() => {
      const scroller = document.querySelector('#scroll');
      Object.assign(scroller.style, { position: 'fixed', left: 'calc(50% - 110px)', top: 'calc(50% - 45px)' });
      scroller.firstElementChild.style.width = '900px';
      scroller.scrollTo(0, 0);
      return [innerWidth / 2, innerHeight / 2].map(Math.round).join();
    })()`);
    for (const target of [middle, undefined]) {
      const under = await action<typeof scrolled>('scroll', { target, dy: 50 });
      assert.deepEqual([under.scrolled, under.moved], [true, [{ element: 'div#scroll', dx: 0, dy: 50 }]], `Target: ${target}`);
    }
    // The page turns the wheel into another scroll, which is not what the Agent asked for.
    for (const [dx, dy, setup] of [
      [40, 0, ''], [0, -20, ''],
      // Nothing has room left below.
      [40, 0, 'scroller.scrollTop = 10_000; scrollTo(0, 10_000);'],
    ] as const) {
      await page.evaluate(`{
        const scroller = document.querySelector('#scroll');
        ${setup}
        scroller.addEventListener('wheel', (event) => {
          event.preventDefault();
          scroller.scrollBy(${dx}, ${dy});
        }, { passive: false, once: true });
      }`);
      const other = await action<typeof scrolled>('scroll', { target: '#scroll', dy: 50 });
      assert.deepEqual([other.scrolled, other.moved], [false, [{ element: 'div#scroll', dx, dy }]], `${dx},${dy} ${setup}`);
    }
    await page.evaluate('scrollTo(0, 0)');

    const dock = dockOn(page);
    const waiting = call('wait', {
      function: '(window.waitStarted = true, false)', text: 'Never present', timeoutMs: 30_000,
    });
    await waitFor(() => page.evaluate('window.waitStarted'), Boolean, 'The Agent wait should start polling');
    await dock.click('Take over');
    const taken = performance.now();
    expectToolError(await waiting, 'USER_IN_CONTROL');
    assert.ok(performance.now() - taken < 3_000, 'Take over should end the wait promptly');
  });
});

test('the input gate stays open after a wheel until the pages it can move have drawn', async () => {
  await withHarness({}, async (harness) => {
    const frame = `${harness.urls.localhost}/frame.html?name=wheel-child`;
    const { page, action, tabId } = await openPage(harness, 'Wheel gate',
      `${harness.urls.main}/waits.html?${new URLSearchParams({ frame })}`);
    const worker = await extensionWorker(harness);
    // Chrome passes a wheel that an iframe did not use up to the page only after it has answered the step.
    await worker.evaluate(`{
      const send = chrome.debugger.sendCommand.bind(chrome.debugger);
      chrome.debugger.sendCommand = async (target, method, params) => {
        if (globalThis.wheelAt && !globalThis.closedAt && method === 'Input.setIgnoreInputEvents' && params.ignore) {
          globalThis.closedAt = Date.now();
        }
        const result = await send(target, method, params);
        if (target.tabId === ${tabId} && params?.type === 'mouseWheel') globalThis.wheelAt = Date.now();
        return result;
      };
    }`);
    await page.evaluate(`{
      window.drawnAt = [];
      const next = () => { drawnAt.push(Date.now()); requestAnimationFrame(next); };
      requestAnimationFrame(next);
    }`);
    const { scrolled } = await action<{ scrolled: boolean }>('scroll', { target: '#wheel-child-choice', dy: 30 });
    assert.equal(scrolled, true);
    const [wheelAt, closedAt] = await worker.evaluate<number[]>('[globalThis.wheelAt, globalThis.closedAt]');
    const drawn = (await page.evaluate<number[]>('drawnAt')).filter((at) => at > wheelAt && at <= closedAt);
    assert.ok(drawn.length >= 2, `The gate closed after ${closedAt - wheelAt} ms and ${drawn.length} drawn frame(s)`);
  });
});

test('a frame that stops answering after a wheel does not keep the input gate open', async () => {
  await withHarness({}, async (harness) => {
    const frame = `${harness.urls.localhost}/frame.html?name=busy-child`;
    const { action, call, tabId } = await openPage(harness, 'Busy wheel',
      `${harness.urls.main}/waits.html?${new URLSearchParams({ frame })}`);
    const worker = await extensionWorker(harness);
    await worker.evaluate(`{
      const send = chrome.debugger.sendCommand.bind(chrome.debugger);
      chrome.debugger.sendCommand = async (target, method, params) => {
        if (globalThis.wheelAt && !globalThis.closedAt && method === 'Input.setIgnoreInputEvents' && params.ignore) {
          globalThis.closedAt = Date.now();
        }
        const result = await send(target, method, params);
        if (target.tabId === ${tabId} && params?.type === 'mouseWheel') globalThis.wheelAt = Date.now();
        return result;
      };
    }`);
    await action('scroll', { target: '#busy-child-choice', dy: 1 });
    await worker.evaluate('void (globalThis.wheelAt = globalThis.closedAt = undefined)');
    const child = await harness.person.connectFrame(frame);
    // The frame answers the wheel first, and is busy from then on.
    await child.evaluate(`void addEventListener('wheel', () => setTimeout(() => {
      const end = Date.now() + 5000;
      while (Date.now() < end);
    }), { passive: true })`);
    const scroll = call('scroll', { target: '#busy-child-choice', dy: 30 });
    const open = await waitFor(() => worker.evaluate<number | null>('globalThis.closedAt ? closedAt - wheelAt : null'),
      (value) => value !== null, 'The gate should close');
    await scroll;
    // At most 0.9 s for the frame and 0.9 s for the page around it.
    assert.ok(open !== null && open < 2_200, `The gate stayed open for ${open} ms`);
  });
});

test('console and raw event logs preserve order, exception stacks and sequence filtering', async () => {
  await withHarness({}, async (harness) => {
    const { action, call } = await openPage(harness, 'Console and events', `${harness.urls.extra}/console.html`);
    type ConsoleEntry = { seq: number; level: string; text: string; stack?: unknown };
    const read = (args = {}) => action<{ entries: ConsoleEntry[] }>('console', args);
    const before = await read();
    const seq = before.entries.at(-1)?.seq ?? 0;
    await action('cdp', { method: 'Runtime.enable' });
    const eventsBefore = await action<{ latestSeq: number }>('events', { methodPrefix: 'Runtime.' });
    await action('click', { target: '#emit' });

    const { entries } = await waitFor(() => read({ sinceSeq: seq }),
      ({ entries }) => entries.some(({ text }) => text.includes('fixture exception')) &&
        entries.some(({ text }) => text.includes('404')),
      'Console should contain the exception and the failed resource');
    const info = entries.find(({ text }) => text.includes('fixture info'));
    const warning = entries.find(({ text }) => text.includes('fixture warning'));
    const exception = entries.find(({ text }) => text.includes('fixture exception'));
    assert.ok(info && warning && exception);
    assert.ok(seq < info.seq && info.seq < warning.seq && warning.seq < exception.seq);
    assert.match(JSON.stringify(exception.stack), /fixtureException/);
    const filtered = await read({ level: warning.level, sinceSeq: info.seq });
    assert.ok(filtered.entries.some(({ seq }) => seq === warning.seq));
    assert.ok(filtered.entries.every(({ level, seq }) => level === warning.level && seq > info.seq));

    const raw = await action<{ latestSeq: number; events: { method: string; seq: number }[] }>('events', {
      methodPrefix: 'Runtime.console', sinceSeq: eventsBefore.latestSeq,
    });
    assert.equal(raw.events.filter(({ method }) => method === 'Runtime.consoleAPICalled').length, 2);
    assert.ok(raw.events.every(({ seq }) => seq > eventsBefore.latestSeq && seq <= raw.latestSeq));

    const network = await action('network', { urlIncludes: 'missing-console-resource', status: 404 });
    assert.match(JSON.stringify(network), /missing-console-resource/);
    await action('network', { action: 'clear' });
    assert.doesNotMatch(JSON.stringify(await call('network')), /missing-console-resource/);
  });
});

test('network results, events and raw browser commands mask credentials in every body encoding', async () => {
  await withHarness({}, async (harness) => {
    const { page, action } = await openPage(harness, 'Masked bodies', `${harness.urls.main}/results.html`);
    await action('network');
    const binary = [0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 0xff];
    await page.evaluate(`(async () => {
      const send = async (name, type, body, headers = {}) => {
        const response = await fetch('/echo?' + new URLSearchParams({ name, type }), { method: 'POST', body, headers });
        await response.arrayBuffer();
      };
      const json = JSON.stringify({ item: 'kettle', password: 'leak-json' });
      const form = new FormData();
      form.set('item', 'kettle');
      form.set('password', 'leak-multipart');
      form.set('details', JSON.stringify({ apiKey: 'leak-nested' }));
      form.set('photo', new File([new Uint8Array(${JSON.stringify(binary)})], 'photo.png', { type: 'image/png' }));
      form.set('token', 'leak-after-file');
      await send('multipart', 'application/octet-stream', form);
      await send('json', 'application/octet-stream', json);
      await send('form', 'application/octet-stream', new URLSearchParams({ item: 'kettle', password: 'leak-form' }));
      await send('latin1', 'application/octet-stream', Uint8Array.from('{"item":"kettle caf\\xe9","password":"leak-latin"}', (c) => c.charCodeAt(0)));
      await send('utf16', 'application/octet-stream', new Uint8Array(Uint16Array.from('\\ufeff{"item":"kettle","password":"leak-utf16"}', (c) => c.charCodeAt(0)).buffer));
      await send('lines', 'application/x-ndjson', json + '\\n' + json + '\\n');
      await send('cut', 'application/json', json.slice(0, -4));
      await send('binary', 'application/octet-stream', new Uint8Array(${JSON.stringify(binary)}));
      await new Promise((resolve) => {
        const socket = new WebSocket('ws://' + location.host + '/socket?token=leak-socket');
        socket.onclose = resolve;
      });
    })()`);

    // Everything the Agent could read: the text itself, and each base64 string decoded.
    const readable = (value: unknown) => {
      const text = JSON.stringify(value) ?? '';
      const decoded = [...text.matchAll(/"([A-Za-z0-9+/]{8,}={0,2})"/g)].map(([, data]) => Buffer.from(data, 'base64'));
      return [text, ...decoded.flatMap((data) => [data.toString('latin1'), data.toString('utf16le')])].join('\n');
    };
    type Body = { body: string; base64Encoded: boolean };
    // Chrome tells of the socket's end last, so by then the MCP server knows of every request.
    await waitFor(() => action<{ events: object[] }>('events', { methodPrefix: 'Network.webSocketClosed' }), ({ events }) => events.length > 0,
      'The news of the requests should come');
    const { requests } = await action<{ requests: { requestId: string; url: string }[] }>('network', { urlIncludes: '/echo' });
    assert.equal(requests.length, 8);
    const problems: string[] = [];
    for (const { requestId, url } of requests) {
      const name = new URL(url).searchParams.get('name')!;
      const detail = await action<{ postData?: string; body: Body }>('network', { action: 'get', requestId });
      const raw = await action<Body>('cdp', { method: 'Network.getResponseBody', params: { requestId } });
      const post = await action<{ postData: string }>('cdp', { method: 'Network.getRequestPostData', params: { requestId } });
      if (name === 'binary') {
        for (const { body, base64Encoded } of [detail.body, raw]) {
          assert.equal(base64Encoded, true);
          assert.deepEqual([...Buffer.from(body, 'base64')], binary);
        }
        continue;
      }
      if (name === 'multipart') {
        assert.equal(detail.body.base64Encoded, true);
        assert.ok(Buffer.from(detail.body.body, 'base64').includes(Buffer.from(binary)), 'The file in the form stays intact');
      }
      for (const [source, value] of Object.entries({ postData: detail.postData, body: detail.body, raw, post })) {
        if (/leak-/.test(readable(value))) problems.push(`${name} ${source}`);
      }
      assert.match(readable(detail.body), /kettle/, name);
    }
    const { events } = await action<{ events: { method: string }[] }>('events', {
      methodPrefix: 'Network.', limit: 500, maxChars: 100_000,
    });
    assert.ok(events.some(({ method }) => method === 'Network.webSocketCreated'));
    for (const event of events) {
      for (const [leak] of readable(event).matchAll(/leak-\w+/g)) problems.push(`${event.method} ${leak}`);
    }
    assert.deepEqual(problems, []);
  });
});

test('a wheel scrolls the page although a Person moves the mouse all the time', async () => {
  await withHarness({}, async (harness) => {
    const { page, action } = await openPage(harness, 'Scroll and mouse', `${harness.urls.main}/input.html`);
    await page.evaluate("document.body.style.height = '9000px'");
    let moving = true;
    const mouse = (async () => {
      const sent = [];
      for (let step = 0; moving; step++) { sent.push(page.moveMouse({ x: 300 + step % 300, y: 200 + step % 90 })); await delay(12); }
      await Promise.allSettled(sent);
    })();
    const scrolled: boolean[] = [];
    try {
      for (let time = 0; time < 20; time++) {
        scrolled.push((await action<{ scrolled: boolean }>('scroll', { dy: time % 2 ? -300 : 300 })).scrolled);
      }
    } finally {
      moving = false;
      await mouse;
    }
    assert.deepEqual(scrolled, scrolled.map(() => true));
  });
});
