import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { toolResult, waitFor } from './g1-tools.ts';
import { center, openPage, snapshotRef, textBlock } from './g2-tools.ts';
import { extensionWorker, focusWindow } from './g3-tools.ts';
import type { Harness, PersonPage } from './g3-tools.ts';
import { withHarness } from './harness.ts';
import { dockOn } from './person.ts';

/** Notes the trusted input that a document gets, and that it came back from the browser's memory. */
const prepare = `void (() => {
  window.got = [];
  window.returned = false;
  if (window.prepared) return;
  window.prepared = true;
  addEventListener('pageshow', ({ persisted }) => { if (persisted) window.returned = true; });
  for (const type of ['mousedown', 'click', 'keydown', 'input', 'wheel']) {
    addEventListener(type, (event) => { if (event.isTrusted) got.push(type); });
  }
})()`;
const typed = { key: 'q', code: 'KeyQ', text: 'q' };

type Opened = Awaited<ReturnType<typeof openPage>>;

async function arrive(page: PersonPage, path: string) {
  await waitFor(() => page.evaluate('location.pathname + document.readyState').catch(() => ''), (state) => state === `${path}complete`,
    `The tab should come to ${path}`);
}

async function leave(page: PersonPage, path: string) {
  await page.evaluate(`void (location.href = '${path}')`);
  await arrive(page, path);
}

/** Steps through the history. Says whether Chrome had kept the page, which it does not promise. */
async function step(page: PersonPage, by: -1 | 1, path: string) {
  await page.evaluate(`void history.go(${by})`);
  await arrive(page, path);
  // A page that was loaded anew does not have what the test put into the old one.
  if (!await page.evaluate<boolean>('window.prepared === true')) return false;
  await waitFor(() => page.evaluate('window.returned'), Boolean, 'A kept page should say that it came back');
  return true;
}

/** Repeats a try in which Chrome did not keep the page. */
async function untilKept(attempt: () => Promise<boolean>) {
  for (let tries = 0; tries < 8; tries += 1) if (await attempt()) return;
  assert.fail('Chrome never kept the page');
}

async function setControl(harness: Harness, { readSpace, tabId }: Opened, control: 'AGENT_CONTROL' | 'USER_CONTROL') {
  if ((await readSpace())?.control === control) return;
  const worker = await extensionWorker(harness);
  await worker.evaluate(`chrome.tabs.get(${tabId}).then((tab) => chrome.commands.onCommand.dispatch('toggle-control', tab))`);
  await waitFor(async () => (await readSpace())?.control, (now) => now === control, `The Space should be in ${control}`);
}

/** Runs the Person's input while an action of the Agent is at work. */
async function duringAction({ page, reply }: Opened, input: () => Promise<unknown>) {
  const running = reply('evaluate', { expression: 'window.running = true, new Promise((resolve) => setTimeout(resolve, 600))' });
  await waitFor(() => page.evaluate('window.running'), Boolean, 'The action should run');
  await input();
  await running;
  await page.evaluate('void (window.running = false)');
}

test('the Agent works and the Person\'s input stays out on a page that comes back from the browser\'s memory', async () => {
  await withHarness({}, async (harness) => {
    const opened = await openPage(harness, 'Kept page', `${harness.urls.main}/input.html`);
    const { page, action, reply, windowId } = opened;
    await focusWindow(harness, windowId);
    const human = await center(page, '#human');
    const works = async (text: string) => {
      await page.evaluate('void (observed.mouse.length = 0)');
      await action('click', { target: '#agent' });
      await action('type', { target: '#editor', text, clear: true });
      await action('click', { target: snapshotRef(textBlock(await reply('snapshot')), 'button', 'Agent target') });
      assert.deepEqual(await page.evaluate("[observed.mouse.filter(({ type, id }) => type === 'click' && id === 'agent').length, document.querySelector('#editor').value]"),
        [2, text]);
    };
    /**
     * Chrome tells its debuggers of a kept page some 10 to 50 ms after the page is back, and a call before that is
     * refused, because it was meant for the page before. A result that tells of the navigation shows that it is over.
     */
    const heard = (path: string) => waitFor(async () => JSON.stringify(await reply('evaluate', { expression: '1' })),
      (result) => result.includes('navigated') && result.includes(path), 'The Agent should hear of the page that came back');
    let forward = 0;
    for (let round = 1; round <= 3; round += 1) {
      await untilKept(async () => {
        await page.evaluate(prepare);
        // The Agent's own click leads away, so the page is kept in the middle of an action.
        await action('click', { target: '#next' });
        await arrive(page, '/input-next.html');
        await page.evaluate(prepare);
        await page.evaluate("void (document.querySelector('#fresh').value = 'old')");
        // The Person clicks all the while, also in the moment when the page comes back.
        let back = false;
        const clicking = (async () => { while (!back) await page.click(human).catch(() => undefined); })();
        try {
          if (!await step(page, -1, '/input.html')) return false;
          await delay(300);
        } finally {
          back = true;
          await clicking;
        }
        return true;
      });
      assert.deepEqual(await page.evaluate("[got.filter((type) => type === 'click').length, observed.mouse.filter(({ id }) => id === 'human').length]"),
        [1, 0], `Round ${round}: only the Agent's click on the way out`);
      await page.evaluate(prepare);
      await duringAction(opened, async () => { await page.click(human); await page.keys(typed); });
      assert.deepEqual(await page.evaluate('got'), [], `Round ${round}`);
      await works(`round ${round}`);

      if (await step(page, 1, '/input-next.html')) {
        forward += 1;
        await heard('/input-next.html');
        await action('type', { target: '#fresh', text: 'new', clear: true });
        assert.equal(await page.evaluate("document.querySelector('#fresh').value"), 'new');
      }
      await step(page, -1, '/input.html');
      await heard('/input.html');
      await works(`round ${round} again`);
    }
    assert.ok(forward > 0, 'A step forward should lead to a kept page at least once');
  });
});

test('a page that comes back shows who is in control now, and its Dock works', async () => {
  await withHarness({}, async (harness) => {
    const opened = await openPage(harness, 'Kept Dock', `${harness.urls.main}/input.html`);
    const { page, windowId, readSpace, spaceId } = opened;
    const dock = dockOn(page);
    const control = async () => (await readSpace())?.control;
    const click = async (button: string, leadsTo: string) => {
      await dock.click(button);
      await waitFor(control, (now) => now === leadsTo, `${button} should lead to ${leadsTo}`);
    };
    const agent = () => setControl(harness, opened, 'AGENT_CONTROL');
    const person = () => setControl(harness, opened, 'USER_CONTROL');
    const paused = async () => { if (await control() !== 'AGENT_PAUSED') await click('Pause', 'AGENT_PAUSED'); };
    const claimed = async () => { if (await control() !== 'AGENT_CONTROL') toolResult(await harness.callTool(0, 'space_claim', { spaceId })); };
    const released = async () => { if (await control() === 'AGENT_CONTROL') toolResult(await harness.callTool(0, 'space_release', { spaceId })); };
    /** Leaves the page in one state of the Space, and comes back in another. */
    const comeBack = (before: () => Promise<void>, now: () => Promise<void>) => untilKept(async () => {
      await before();
      await page.evaluate(prepare);
      await leave(page, '/results.html');
      await now();
      return step(page, -1, '/input.html');
    });
    const human = await center(page, '#human');
    const personClicks = async () => {
      await page.evaluate('void (got.length = 0)');
      await page.click(human);
      return page.evaluate<string[]>('got');
    };
    const isPersons = (why: string) => waitFor(personClicks, (got) => got.includes('click'), why);
    await focusWindow(harness, windowId);

    await comeBack(agent, person);
    await dock.button('Give back');
    await isPersons('The Person took over, so the page is theirs');

    await comeBack(person, agent);
    await dock.button('Take over');
    await page.evaluate(prepare);
    await duringAction(opened, async () => { await page.click(human); await page.keys(typed); });
    assert.deepEqual(await page.evaluate('got'), [], 'The Agent has control again');

    await comeBack(paused, paused);
    assert.deepEqual(await personClicks(), []);
    await click('Resume', 'AGENT_CONTROL');
    await comeBack(agent, agent);
    await click('Take over', 'USER_CONTROL');
    await click('Give back', 'AGENT_CONTROL');

    await comeBack(claimed, released);
    await isPersons('A released Space leaves the page to the Person');
    await comeBack(released, claimed);
    await click('Stop', 'STOPPED');
    await isPersons('Stop leaves the page to the Person');
  });
});

test('a page that comes back keeps its shield, and shows nothing old, until the extension answers', async () => {
  await withHarness({}, async (harness) => {
    const opened = await openPage(harness, 'Slow answer', `${harness.urls.main}/input.html`);
    const { page, windowId } = opened;
    await focusWindow(harness, windowId);
    const worker = await extensionWorker(harness);
    const human = await center(page, '#human');
    const hidden = () => page.evaluate("document.querySelector('browser-pact-overlay').hasAttribute('data-capture')");
    const busy = () => worker.evaluate<boolean>('globalThis.busy');
    await untilKept(async () => {
      await page.evaluate(prepare);
      await leave(page, '/results.html');
      await worker.evaluate('void (globalThis.busy = true, setTimeout(() => { const end = Date.now() + 1500; while (Date.now() < end); globalThis.busy = false; }))');
      const until = Date.now() + 1_000;
      if (!await step(page, -1, '/input.html')) return false;
      const wasHidden = await hidden();
      await page.click(human);
      await page.keys(typed);
      const got = await page.evaluate('got');
      // On a slow machine the worker can have answered by now, and then the try shows nothing.
      if (Date.now() >= until) return false;
      assert.deepEqual([wasHidden, got], [true, []]);
      return true;
    });
    await waitFor(busy, (value) => !value, 'The extension should answer again');
    await waitFor(hidden, (value) => !value, 'The Dock should show again');
    await dockOn(page).click('Take over');
    await waitFor(async () => (await opened.readSpace())?.control, (now) => now === 'USER_CONTROL', 'Take over should work');
  });
});

for (const [site, origin] of [['the same site', 'main'], ['another site', 'localhost']] as const) {
  test(`a frame of ${site} works when its page comes back from the browser's memory`, async () => {
    await withHarness({}, async (harness) => {
      const frameUrl = `${harness.urls[origin]}/frame.html?name=child`;
      const opened = await openPage(harness, 'Kept frame', `${harness.urls.main}/waits.html?${new URLSearchParams({ frame: frameUrl })}`);
      const { page, action, reply, windowId } = opened;
      await focusWindow(harness, windowId);
      const inFrame = async (expression: string) => (origin === 'main'
        ? page.evaluate(`document.querySelector('iframe').contentWindow.eval(${JSON.stringify(expression)})`)
        : (await harness.person.connectFrame(frameUrl)).evaluate(expression));
      // The second time the page is kept without its shield.
      for (const before of ['AGENT_CONTROL', 'USER_CONTROL'] as const) {
        await untilKept(async () => {
          await setControl(harness, opened, before);
          await page.evaluate(prepare);
          await inFrame(prepare);
          await leave(page, '/results.html');
          await setControl(harness, opened, 'AGENT_CONTROL');
          return step(page, -1, '/waits.html');
        });
        assert.equal(await inFrame('window.returned'), true, 'Chrome should have kept the frame');

        await inFrame("void (got.length = 0, document.querySelector('input').focus())");
        const frame = await center(page, 'iframe');
        await duringAction(opened, async () => {
          for (const y of [-40, -20, 0, 20, 40]) await page.click({ x: frame.x - 100, y: frame.y + y });
          await page.keys(typed);
        });
        assert.deepEqual(await inFrame('got'), [], `Kept in ${before}`);

        await action('click', { target: '#child-choice' });
        assert.equal(await inFrame("document.querySelector('output').value"), 'child activated');
        await inFrame("void (document.querySelector('output').value = '')");
        await action('type', { target: '#child-editor', text: before, clear: true });
        assert.equal(await inFrame("document.querySelector('input').value"), before);
        assert.match(textBlock(await reply('snapshot')), /child frame choice/);
      }
    });
  });
}
