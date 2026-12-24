import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { expectToolError, waitFor } from './g1-tools.ts';
import type { SpaceSummary } from '../../shared/protocol.ts';
import { brokerError, brokerResult, center, keyStep, openBrokerPage, openPage } from './g2-tools.ts';
import { extensionWorker, focusWindow, holdAnswer, openOverview } from './g3-tools.ts';
import type { Harness, PersonPage } from './g3-tools.ts';
import { withHarness } from './harness.ts';

type Action = 'pause' | 'resume' | 'takeover' | 'giveBack' | 'stop';

/** A page of an Agent whose Space the Person controls from the Overview, which works at any moment of an action. */
async function openSpace(harness: Harness, name: string, path: string) {
  const space = await openPage(harness, name, `${harness.urls.main}${path}`);
  const overview = await openOverview(harness);
  const person = async (action: Action) => {
    const reply = await overview.evaluate<{ ok: boolean; error?: string }>(
      `chrome.runtime.sendMessage(${JSON.stringify({ type: 'overview-action', action, spaceId: space.spaceId })})`);
    assert.deepEqual(reply, { ok: true }, `The Person should be able to ${action}`);
  };
  const worker = await extensionWorker(harness);
  /** The Overview offers no Take over during a pause; the shortcut works then too. */
  const takeOver = async () => {
    await focusWindow(harness, space.windowId);
    await worker.evaluate("void chrome.commands.onCommand.dispatch('toggle-control')");
    await waitFor(space.readSpace, (state) => state?.control === 'USER_CONTROL', 'The Person should have control');
  };
  // An action that ends too early must fail the test where it is awaited, after which the harness closes.
  const action = <T extends object>(...args: Parameters<typeof space.action>) => {
    const result = space.action<T>(...args);
    void result.catch(() => undefined);
    return result;
  };
  return { ...space, action, person, takeOver };
}

/** Long enough that a slow machine still pauses in the middle of it. */
const text = 'the quick brown fox jumps over the lazy dog '.repeat(3).trim();
const editor = (page: PersonPage) => page.evaluate<string>("document.querySelector('#editor').value");
const typedSome = (page: PersonPage) => waitFor(() => editor(page), (value) => value.length > 4, 'The Agent should type');
/** What the page has once nothing more comes. */
async function settled(read: () => Promise<string>) {
  let value = await read();
  for (let same = 0; same < 10; same += 1) {
    await delay(100);
    const now = await read();
    if (now !== value) same = -1;
    value = now;
  }
  return value;
}
const keysDown = (page: PersonPage) => page.evaluate<string>("observed.keys.filter(({ type }) => type === 'keydown').map(({ key }) => key).join('')");

/** The one count of a typing into a field: the click on it, and the keys. */
const sentKeys = (count: number) => new RegExp(`^(?!.*input step).* Already sent to the page: 1 of 1 clicks, ${count} of ${text.length} keys\\.`);

/** Makes each search of the page for an element take a while, so that the Person can act in the middle of it. */
const slowSearch = (page: PersonPage, ms = 500) => page.evaluate(`void (() => {
  const search = Document.prototype.querySelectorAll;
  Document.prototype.querySelectorAll = function(selector) {
    if (!/agent|human|editor|nowhere/.test(selector)) return search.call(this, selector);
    document.documentElement.dataset.searching = 'yes';
    for (const end = performance.now() + ${ms}; performance.now() < end;);
    return search.call(this, selector);
  };
})()`);

test('typing and pressing go on at Resume, with each key once', { timeout: 90_000 }, async () => {
  await withHarness({}, async (harness) => {
    const { page, action, person } = await openSpace(harness, 'Pause typing', '/input.html');
    const typing = action<{ typed: number; value: string }>('type', { target: '#editor', text, slowly: true, submit: true });
    for (let round = 0; round < 3; round += 1) {
      const before = (await editor(page)).length;
      await waitFor(() => editor(page), (value) => value.length > before + 4, 'The Agent should go on');
      await person('pause');
      const held = await settled(() => editor(page));
      assert.ok(held.length < text.length, 'The pause should come in the middle');
      await person('resume');
    }
    const receipt = await typing;
    assert.deepEqual([receipt.typed, receipt.value], [text.length, text]);
    assert.equal(await keysDown(page), `${text}Enter`);
    assert.equal(await page.evaluate('observed.submissions'), 1);

    await page.evaluate('observed.keys.length = 0');
    const answer = await holdAnswer(await extensionWorker(harness), "params?.type === 'keyDown' && params.key === 'x'", 10);
    const pressing = action<{ pressed: string }>('press', { keys: 'x', repeat: 50 });
    await answer.held();
    await person('pause');
    await answer.goOn();
    assert.equal(await settled(() => keysDown(page)), 'x'.repeat(10), 'The key that is down is let go, and no other pressed');
    await person('resume');
    await pressing;
    assert.equal(await keysDown(page), 'x'.repeat(50));
  });
});

test('what is left of the text goes only to the field it was meant for', { timeout: 90_000 }, async () => {
  await withHarness({}, async (harness) => {
    const { page, call, person } = await openSpace(harness, 'Pause and move', '/input.html');
    const typing = call('type', { target: '#editor', text, slowly: true });
    await typedSome(page);
    await person('pause');
    const held = await settled(() => editor(page));
    await page.evaluate("document.querySelector('#other').focus()");
    await person('resume');
    const moved = expectToolError(await typing, 'ELEMENT_NOT_ACTIONABLE');
    assert.match(moved, /paused.*focus moved to input#other/);
    assert.match(moved, sentKeys(held.length));
    assert.deepEqual([await editor(page), await page.evaluate("document.querySelector('#other').value")], [held, '']);

    await page.evaluate("document.querySelector('#editor').value = ''");
    const again = call('type', { target: '#editor', text, slowly: true });
    await typedSome(page);
    await person('pause');
    const last = await settled(() => editor(page));
    await page.evaluate("void (location.href = '/input-next.html')");
    await waitFor(() => page.evaluate('location.pathname + document.readyState'), (state) => state === '/input-next.htmlcomplete', 'The page should leave');
    await page.evaluate("document.querySelector('#fresh').focus()");
    await person('resume');
    const left = expectToolError(await again, 'INPUT_INTERRUPTED');
    assert.match(left, /navigated while the agent was paused/);
    assert.match(left, sentKeys(last.length));
    assert.deepEqual(await page.evaluate("[document.querySelector('#fresh').value, newKeys]"), ['', []]);
  });
});

test('a pause after the clearing does not make the field with the focus the right one', { timeout: 60_000 }, async () => {
  await withHarness({}, async (harness) => {
    const { page, call, person } = await openSpace(harness, 'Pause after clearing', '/input.html');
    const worker = await extensionWorker(harness);
    const answer = await holdAnswer(worker, "params?.type === 'keyUp' && params.key === 'Backspace'");
    await page.evaluate(`void (() => {
      const field = document.querySelector('#editor');
      field.value = 'old';
      field.addEventListener('input', () => document.querySelector('#other').focus(), { once: true });
    })()`);
    const typing = call('type', { target: '#editor', text: 'private', clear: true });
    await answer.held();
    await person('pause');
    await answer.goOn();
    await settled(() => editor(page));
    await person('resume');
    assert.match(expectToolError(await typing, 'ELEMENT_NOT_ACTIONABLE'), /focus moved/);
    assert.deepEqual([await editor(page), await page.evaluate("document.querySelector('#other').value")], ['', '']);
  });
});

test('a click that was paused before it went out finds its target again at Resume', { timeout: 90_000 }, async () => {
  await withHarness({}, async (harness) => {
    const { page, action, person } = await openSpace(harness, 'Pause a click', '/input.html');
    await slowSearch(page);
    const searching = () => waitFor(() => page.evaluate("document.documentElement.dataset.searching ?? ''"), Boolean, 'The Agent should search');
    for (const [tool, args] of [['click', { target: '#agent' }], ['type', { target: '#editor', text: 'ab' }]] as const) {
      await page.evaluate("delete document.documentElement.dataset.searching; observed.mouse.length = 0; document.querySelector('#editor').value = ''");
      const acting = action<object>(tool, args);
      await searching();
      await person('pause');
      await delay(900);
      // Another control takes the place where the target was.
      await page.evaluate(`document.querySelector('main').prepend(document.querySelector('${tool === 'click' ? '#human' : '#other'}'), document.querySelector('#move-focus'))`);
      await delay(300);
      assert.deepEqual(await page.evaluate('observed.mouse'), []);
      await person('resume');
      await acting;
      const clicked = await page.evaluate<{ type: string; id: string }[]>('observed.mouse');
      assert.deepEqual(clicked.map(({ type, id }) => `${type} ${id}`), ['mousedown', 'mouseup', 'click'].map((type) => `${type} ${args.target.slice(1)}`));
    }
    assert.equal(await editor(page), 'ab');
  });
});

test('a drag that has begun ends before the pause, and the receipt comes after it', { timeout: 60_000 }, async () => {
  await withHarness({}, async (harness) => {
    const { page, action, person } = await openSpace(harness, 'Pause a drag', '/input.html');
    await page.evaluate(`void (window.downs = 0, window.ups = 0,
      addEventListener('mousedown', (event) => { if (event.isTrusted) downs += 1; }, true),
      addEventListener('mouseup', (event) => { if (event.isTrusted) ups += 1; }, true))`);
    const [from, to] = [await center(page, '#agent'), await center(page, 'h1')];
    const dragging = action<{ kind: string }>('drag', { from: `${from.x},${from.y}`, to: `${to.x},${to.y}` });
    await waitFor(() => page.evaluate('downs'), (downs) => downs === 1, 'The drag should begin');
    await person('pause');
    await waitFor(() => page.evaluate('ups'), (ups) => ups === 1, 'The drag should end');
    await delay(300);
    await person('resume');
    assert.equal((await dragging).kind, 'pointer');
    assert.deepEqual(await page.evaluate('[downs, ups]'), [1, 1]);
  });
});

test('the time of a pause does not count for what a tool waits for', { timeout: 60_000 }, async () => {
  await withHarness({}, async (harness) => {
    const { page, action, person } = await openSpace(harness, 'Pause a wait', '/input.html');
    const show = (value: string) => page.evaluate(`void (document.querySelector('#status').value = ${JSON.stringify(value)})`);
    for (const [tool, args] of [
      ['wait', { text: 'ready now', timeoutMs: 5_000 }],
      ['press', { keys: 'F2', waitForText: 'ready now', waitTimeoutMs: 5_000 }],
    ] as const) {
      await show('');
      const waiting = action<object>(tool, args);
      await delay(500);
      await person('pause');
      await delay(6_000);
      await person('resume');
      await show('ready now');
      await waiting;
    }
  });
});

test('Take over and Stop end an action with their own code, whatever it is doing', { timeout: 120_000 }, async () => {
  await withHarness({}, async (harness) => {
    const { page, call, person, takeOver } = await openSpace(harness, 'Take over in the middle', '/input.html');
    await slowSearch(page, 1_200);
    const during: [string, string, Record<string, unknown>][] = [
      ['the search', 'hover', { target: '#agent' }], ['the search', 'scroll', { target: '#agent', dy: 50 }],
      ['the search', 'click', { target: '#agent' }], ['the search', 'click', { target: '#nowhere' }],
      ['the search', 'screenshot', { target: '#agent', format: 'png' }], ['the search', 'upload', { target: '#agent', files: [import.meta.filename] }],
      ['a wait', 'wait', { text: 'never', timeoutMs: 5_000 }], ['a wait', 'press', { keys: 'F2', waitForText: 'never', waitTimeoutMs: 5_000 }],
    ];
    for (const paused of [false, true]) {
      for (const [when, tool, args] of during) {
        const acting = call(tool, args);
        await delay(when === 'the search' ? 250 : 600);
        if (paused) {
          await person('pause');
          await delay(400);
        }
        const started = performance.now();
        await (paused ? takeOver() : person('takeover'));
        expectToolError(await acting, 'USER_IN_CONTROL');
        assert.ok(performance.now() - started < 1_500, `${tool} should end at once`);
        await person('giveBack');
      }
    }
    // A page that does not get quiet holds up a picture.
    await page.evaluate("void setInterval(() => { document.querySelector('#status').value = String(Math.random()); }, 20)");
    for (const tool of ['screenshot', 'snapshot']) {
      const picture = call(tool === 'snapshot' ? 'press' : tool, tool === 'snapshot' ? { keys: 'F2', snapshot: true } : { format: 'png' });
      await delay(500);
      await person('takeover');
      expectToolError(await picture, 'USER_IN_CONTROL');
      await person('giveBack');
    }
    assert.deepEqual(await page.evaluate('observed.mouse'), [], 'What was ended does nothing later');

    const typing = call('type', { target: '#editor', text, slowly: true });
    await typedSome(page);
    await person('pause');
    const held = await settled(() => editor(page));
    await person('stop');
    assert.match(expectToolError(await typing, 'STOPPED'), sentKeys(held.length));
    await delay(300);
    assert.equal(await editor(page), held);
  });
});

test('calls that waited behind a paused action come after the rest of it', { timeout: 90_000 }, async () => {
  await withHarness({}, async (harness) => {
    const { page, action, call, person } = await openSpace(harness, 'Pause a queue', '/input.html');
    const typing = action('type', { target: '#editor', text, slowly: true });
    await typedSome(page);
    const reading = call('evaluate', { expression: "document.querySelector('#editor').value" });
    await person('pause');
    assert.ok((await settled(() => editor(page))).length < text.length, 'The pause should come in the middle');
    await person('resume');
    assert.ok(String(await reading).includes(text), 'The call behind the typing should see all of the text');
    await typing;
  });
});

test('a click that is aimed again after a pause counts once', { timeout: 60_000 }, async () => {
  await withHarness({}, async (harness) => {
    const { page, call, person } = await openSpace(harness, 'Aim twice', '/input.html');
    const answer = await holdAnswer(await extensionWorker(harness), "params?.type === 'mouseMoved'");
    const typing = call('type', { target: '#editor', text, slowly: true });
    await answer.held();
    await person('pause');
    await answer.goOn();
    await delay(300);
    assert.deepEqual(await page.evaluate('observed.mouse'), []);
    await person('resume');
    await typedSome(page);
    await person('pause');
    const held = await settled(() => editor(page));
    await person('stop');
    assert.match(expectToolError(await typing, 'STOPPED'), sentKeys(held.length));
  });
});

test('a request that the MCP server gives up on, or whose tab closes, is over although the Agent is paused', { timeout: 90_000 }, async () => {
  await withHarness({}, async (harness) => {
    const { broker, page, tabId, batch } = await openBrokerPage(harness, 'Given up', `${harness.urls.main}/input.html`);
    const { spaces } = brokerResult<{ spaces: SpaceSummary[] }>(await broker.request('spaces.list', {}));
    const { spaceId } = spaces.find(({ tabs }) => tabs.some((tab) => tab.tabId === tabId))!;
    const overview = await openOverview(harness);
    const person = (action: Action) => overview.evaluate(`chrome.runtime.sendMessage(${JSON.stringify({ type: 'overview-action', action, spaceId })})`);
    brokerResult(await batch([{ method: 'Input.dispatchMouseEvent', params: { type: 'mouseMoved', x: 1, y: 1 } }]));
    await page.evaluate("document.querySelector('#editor').focus()");
    const steps = Array.from('x'.repeat(200), (letter) => [keyStep('keyDown', letter), keyStep('keyUp', letter)]).flat();
    const typing = broker.request('input.batch', { tabId, steps, deadlineMs: 60_000, requestId: 'typing' }, 60_000);
    await typedSome(page);
    const behind = broker.request('cdp', { tabId, method: 'Runtime.evaluate', params: { expression: "document.title = 'late'" }, requestId: 'behind' }, 60_000);
    await person('pause');
    const held = await settled(() => editor(page));
    assert.ok(held.length < 200, 'The pause should come in the middle');
    for (const runId of ['behind', 'typing']) brokerResult(await broker.request('run.cancel', { runId }));
    brokerError(await behind, 'STOPPED');
    assert.equal(brokerError(await typing, 'STOPPED').data?.dispatched, held.length * 2);
    await person('resume');
    assert.equal(await settled(() => editor(page)), held);
    assert.notEqual(await page.evaluate('document.title'), 'late');

    const tool = await openSpace(harness, 'Closed in a pause', '/input.html');
    const closed = tool.call('type', { target: '#editor', text, slowly: true });
    await typedSome(tool.page);
    await tool.person('pause');
    const { length } = await settled(() => editor(tool.page));
    await harness.person.closeTab(tool.tabId);
    const message = String(await closed);
    assert.match(message, /^(TAB|SPACE)_CLOSED: /);
    assert.match(message, sentKeys(length));
  });
});

test('a pause longer than two minutes ends every waiting call, says what was sent, and nothing goes out later', { timeout: 200_000 }, async () => {
  await withHarness({}, async (harness) => {
    const { page, tabId, person } = await openSpace(harness, 'Long pause', '/input.html');
    const call = async (name: string, args: Record<string, unknown>) => {
      const reply = await harness.agents[0].callTool({ name, arguments: { tabId, ...args } }, undefined, { timeout: 180_000 });
      return expectToolError((reply.content as { text: string }[])[0].text, 'AGENT_PAUSED_TIMEOUT');
    };
    const typing = call('browser_type', { target: '#editor', text, slowly: true });
    await typedSome(page);
    const behind = ['first', 'second'].map((name) => call('browser_evaluate', { expression: `document.title = '${name}'` }));
    await person('pause');
    const paused = performance.now();
    const held = await settled(() => editor(page));
    const title = await page.evaluate('document.title');
    const [answer, ...others] = await Promise.all([typing, ...behind]);
    // One clock for all: with one after the other, the last would end after six minutes.
    assert.ok(performance.now() - paused < 160_000, 'All calls should end with the same pause');
    assert.match(answer, sentKeys(held.length));
    for (const message of [answer, ...others]) assert.match(message, /did not resume within 120000 ms/);
    await person('resume');
    assert.equal(await settled(() => editor(page)), held, 'The rest is not typed later');
    assert.equal(await page.evaluate('document.title'), title, 'No call that has been answered is carried out');
  });
});
