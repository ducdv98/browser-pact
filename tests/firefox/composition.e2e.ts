import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { until } from '../unit/firefox-fixture.ts';
import { firefoxHarness } from './harness.ts';
import { firefoxPerson } from './person.ts';

/**
 * A page with one field of a kind, which tells the server every event of composed or typed text. It can be kept busy, so
 * that all of the Person's composed text is waiting before the first of it is handled.
 */
async function textSite(t: TestContext, field: string) {
  let log: { seq: number; type: string; inputType?: string; data?: string | null; composing?: boolean }[] = [];
  let value = '';
  let shield = false;
  let busy = false;
  let waiting = false;
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      if (request.url === '/event') log.push(JSON.parse(body));
      else if (request.url === '/state') {
        ({ value, shield } = JSON.parse(body));
        response.writeHead(200).end(busy ? 'busy' : '');
        if (busy) { busy = false; waiting = true; }
        return;
      } else {
        response.writeHead(200, { 'Content-Type': 'text/html' }).end(`<title>text</title>${field}<script>
          const field = window.shadowField ?? document.querySelector('#field');
          field.focus();
          // Two reports can arrive in the other order than they left in, so each is numbered.
          let seq = 0;
          for (const type of ['compositionstart', 'compositionupdate', 'compositionend', 'beforeinput', 'textInput', 'input']) {
            addEventListener(type, ({ inputType, data, isComposing }) => {
              fetch('/event', { method: 'POST',
                body: JSON.stringify({ seq: seq++, type, inputType, data, composing: isComposing }) });
            }, { capture: true });
          }
          setInterval(async () => {
            const shield = document.elementFromPoint(innerWidth - 40, 4)?.localName === 'browser-pact-overlay';
            const reply = await fetch('/state', { method: 'POST', body: JSON.stringify({ value: field.value ?? field.textContent, shield }) });
            if (await reply.text()) setTimeout(() => { for (const end = Date.now() + 4_000; Date.now() < end;); }, 100);
          }, 50);
        </script>`);
        return;
      }
      response.writeHead(204).end();
    });
  });
  server.listen(0, '127.0.0.1');
  t.after(() => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }));
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return {
    url: `http://127.0.0.1:${address.port}/`,
    events: () => log.toSorted((a, b) => a.seq - b.seq),
    value: () => value,
    clear() { log = []; },
    shield: () => until(async () => shield || undefined, 'the Shield to be up', t.signal),
    /** Does `act` while the page is too busy to handle anything, and waits until the page has caught up. */
    async whileBusy(act: () => Promise<void>) {
      waiting = false;
      busy = true;
      await until(async () => waiting || undefined, 'the page to be busy', t.signal);
      await delay(400);
      await act();
      await delay(4_500);
    },
  };
}

const fields = {
  'an input': '<input id="field">',
  'a text area': '<textarea id="field"></textarea>',
  'an input in a closed shadow root': `<div id="host"></div><script>
    window.shadowField = document.querySelector('#host').attachShadow({ mode: 'closed' })
      .appendChild(document.createElement('input'));
  </script>`,
  'an editable element': '<div id="field" contenteditable style="height:2em"></div>',
};
const composed = {
  'dead keys': [['dead_acute'], ['e'], ['dead_acute'], ['e']],
  'a code point': [['Control_L', 'Shift_L', 'u'], ['e'], ['9'], ['Return']],
};

/** Each character of the Agent reaches the page as typed text, and nothing else does. */
function assertOnlyTheAgent(events: Awaited<ReturnType<typeof textSite>>['events'] extends () => infer Events ? Events : never, text: string) {
  assert.deepEqual(events.filter(({ type }) => type.startsWith('composition')), []);
  assert.deepEqual(events.filter(({ type }) => type === 'input').map(({ inputType, data, composing }) => [inputType, data, composing]),
    [...text].map((key) => ['insertText', key, false]));
  assert.deepEqual(events.filter(({ type }) => type === 'beforeinput').map(({ data, composing }) => [data, composing]),
    [...text].map((key) => [key, false]));
}

for (const [fieldName, field] of Object.entries(fields)) {
  for (const [name, keys] of Object.entries(composed)) {
    test(`Composed text of ${name} that waits on a busy page leaves ${fieldName} to the Agent`, { timeout: 90_000 }, async (t) => {
      // Dead keys are a key of this layout only.
      execFileSync('setxkbmap', ['us', 'intl']);
      t.after(() => execFileSync('setxkbmap', ['us']));
      const site = await textSite(t, field);
      const harness = await firefoxHarness(t);
      const agent = await harness.agent('Claude Code');
      const created = await agent.call('spaces_create', { name: 'Text', url: site.url });
      assert.equal(created.isError, false, created.text);
      const { tabId } = JSON.parse(created.text);
      await site.shield();
      const person = firefoxPerson(t);
      await site.whileBusy(async () => {
        for (const together of keys) await person.press(...together);
      });
      assert.deepEqual(site.events(), [], 'the page heard of the Person’s composed text');
      assert.equal(site.value(), '');
      const reply = await agent.call('browser_type', { tabId, text: 'xyz' });
      assert.equal(reply.isError, false, reply.text);
      await delay(500);
      assert.equal(site.value(), 'xyz');
      assertOnlyTheAgent(site.events(), 'xyz');
    });
  }

  test(`Composed text of the Person during the Agent’s typing is nothing to ${fieldName}`, { timeout: 90_000 }, async (t) => {
    execFileSync('setxkbmap', ['us', 'intl']);
    t.after(() => execFileSync('setxkbmap', ['us']));
    const site = await textSite(t, field);
    const harness = await firefoxHarness(t);
    const agent = await harness.agent('Claude Code');
    const created = await agent.call('spaces_create', { name: 'Text', url: site.url });
    assert.equal(created.isError, false, created.text);
    const { tabId } = JSON.parse(created.text);
    await site.shield();
    const person = firefoxPerson(t);
    // None of the Person's keys: nothing tells a key of the Person from the same key of the Agent at the same moment.
    const text = 'abcdfghijk'.repeat(10);
    let finished = false;
    const reply = agent.call('browser_type', { tabId, text }).finally(() => { finished = true; });
    await until(async () => site.value() || undefined, 'the typing to start', t.signal);
    await site.whileBusy(async () => {
      for (const together of composed['dead keys']) await person.press(...together);
    });
    while (!finished) for (const together of composed['dead keys']) await person.press(...together);
    assert.equal((await reply).isError, false, (await reply).text);
    await delay(500);
    assert.equal(site.value(), text);
    assertOnlyTheAgent(site.events(), text);
  });
}

test('A choice made while the Shield is up raises no error', { timeout: 90_000 }, async (t) => {
  const site = await textSite(t, '<input id="field"><input type="checkbox" aria-label="Check">');
  const harness = await firefoxHarness(t);
  const agent = await harness.agent('Claude Code');
  const created = await agent.call('spaces_create', { name: 'Text', url: site.url });
  assert.equal(created.isError, false, created.text);
  const { tabId } = JSON.parse(created.text);
  await site.shield();
  assert.equal((await agent.call('browser_console', { tabId })).isError, false);
  const clicked = await agent.call('browser_click', { tabId, target: 'input[type=checkbox]', button: 'left', clickCount: 1 });
  assert.equal(clicked.isError, false, clicked.text);
  await delay(1_000);
  // The `input` event of a checkbox is no InputEvent, and has no `inputType`.
  const console = await agent.call('browser_console', { tabId });
  assert.doesNotMatch(console.text, /inputType|TypeError/);
});
