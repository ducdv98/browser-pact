import assert from 'node:assert/strict';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { ChromePipe } from './chrome-pipe.ts';
import { waitFor } from './g1-tools.ts';
import { openPage } from './g2-tools.ts';
import { extensionWorker, focusWindow } from './g3-tools.ts';
import type { Harness } from './g3-tools.ts';
import { withHarness } from './harness.ts';
import { switchWaylandWindow, typeLetter } from './wayland-keyboard.ts';

const platform = process.env.E2E_OZONE_PLATFORM;
// In headless Chrome and on macOS nothing takes the focus from the Person; the Agent's part still runs there.
const desktop = process.env.E2E_HEADLESS !== '1' && (platform === 'x11' || platform === 'wayland');

const letterCount = (page: { evaluate<T>(expression: string): Promise<T> }) =>
  page.evaluate<number>('document.querySelector("textarea").value.length');

/** Looks until it is so, for a second. Tells whether it became so. */
async function soon(check: () => Promise<boolean>) {
  for (const end = performance.now() + 1_000; !await check();) {
    if (performance.now() > end) return false;
    await delay(20);
  }
  return true;
}

/**
 * The Person goes to a window. On a busy machine Chrome can still report the focus of a moment ago, and the
 * shortcut that changes windows can act late, so only a letter that arrives shows that they are there.
 */
async function settle(page: { evaluate<T>(expression: string): Promise<T> }, there: () => Promise<boolean>, go: () => Promise<unknown>) {
  await waitFor(async () => {
    if (!await there()) {
      await go();
      // A second shortcut would lead away again, so the first gets its time.
      if (!await soon(there)) return false;
    }
    const before = await letterCount(page);
    // Mutter drops keys of a keyboard that was only just plugged in.
    await typeLetter();
    return await soon(async () => await letterCount(page) > before || !await there()) && await there() && await letterCount(page) > before;
  }, Boolean, 'A letter should arrive in the window that the Person went to');
}

/** The page of the Person, and what they type in it through the display server. */
function typist(page: { evaluate<T>(expression: string): Promise<T> }) {
  let sent = 0;
  const arrived = () => letterCount(page);
  const letters = async (count: number) => {
    for (let index = 0; index < count; index++) {
      await typeLetter();
      sent++;
      await delay(80);
    }
  };
  return {
    /** From here on, letters count. */
    async start() {
      sent = await arrived();
    },
    lost: async () => sent - await arrived(),
    letters,
    /** Types until the work is done. */
    async during<T>(work: Promise<T>) {
      let busy = true;
      const done = work.finally(() => { busy = false; });
      done.catch(() => {});
      while (busy) await letters(1);
      return done;
    },
    async allArrive(when: string) {
      const before = await arrived();
      await letters(5);
      await waitFor(arrived, (count) => count >= before + 5, `${when}, all 5 letters should arrive`);
    },
  };
}

/** The Person's own window of the browser, with the focus in a text field. */
async function ownWindow(harness: Harness) {
  const own = await harness.person.open(`${harness.urls.main}/notes.html`);
  const windowId = await harness.person.extension.evaluate<number>(
    'chrome.tabs.query({}).then((tabs) => tabs.find(({ url }) => url.endsWith("/notes.html")).windowId)');
  await own.command('Page.bringToFront');
  await own.evaluate('document.querySelector("textarea").focus()');
  /** The Person goes to this window, and a letter arrives there. */
  const goTo = () => settle(own, async () => (await harness.person.window(windowId)).focused, () => focusWindow(harness, windowId));
  await goTo();
  return { own, windowId, goTo };
}

/**
 * Waits until the Person has the focus back. Before version 161, Chrome on Wayland can move the focus only after a real
 * key in the window that has it, so there the Person types a letter now and then.
 */
async function hasFocus(harness: Harness, windowId: number, message = 'The Person should have the focus back after a click') {
  const { product } = await harness.browser.send<{ product: string }>('Browser.getVersion');
  const needsKey = platform === 'wayland' && Number(/\/(\d+)/.exec(product)![1]) < 161;
  await waitFor(async () => {
    const window = await harness.person.window(windowId);
    if (window.focused || !needsKey) return window;
    await typeLetter();
    await soon(async () => (await harness.person.window(windowId)).focused);
    return harness.person.window(windowId);
  }, ({ focused }) => focused, message);
}

/** An Agent that clicks without a pause, except for what the Person does between two clicks. */
async function steadyAgent(harness: Harness) {
  const space = await openPage(harness, 'Steady', `${harness.urls.main}/input.html`);
  let done = 0, stopped = false;
  let move: (() => Promise<void>) | undefined;
  const work = (async () => {
    while (!stopped) {
      await move?.();
      await space.action('click', { target: '#other' });
      done++;
    }
  })();
  work.catch(() => {});
  const agent = {
    async clicks(count: number) {
      const until = done + count;
      while (done < until) await Promise.race([work, delay(5)]);
    },
    async between(action: () => Promise<void>) {
      const moved = Promise.withResolvers<void>();
      move = async () => {
        move = undefined;
        await action();
        moved.resolve();
      };
      await Promise.race([moved.promise, work]);
    },
    stop() {
      stopped = true;
      return work;
    },
  };
  return { agent, space };
}

/** Everything an Agent does with a pointer or keys, in one Space. Runs `around` with each action. */
async function agentWork(harness: Harness, around: (name: string, action: Promise<object>) => Promise<unknown>) {
  const space = await openPage(harness, 'Behind the Person', `${harness.urls.main}/input.html`);
  const { action, page } = space;
  await around('open', Promise.resolve({}));
  await around('click', action('click', { target: '#agent' }));
  await around('type', action('type', { target: '#editor', text: 'Typed by the Agent', slowly: true }));
  await around('double click', action('click', { target: '#other', clickCount: 2 }));
  // The Person types only the letter a, and none of it may end up here.
  assert.deepEqual(await page.evaluate('[document.querySelector("#status").value, document.querySelector("#editor").value, document.querySelector("#other").value]'),
    ['Agent target clicked', 'Typed by the Agent', '']);
  await action('navigate', { url: `${harness.urls.main}/drag.html` });
  await around('pointer drag', action('drag', { from: '#pointer', to: '#drop' }));
  await around('HTML5 drag', action('drag', { from: '#native', to: '#drop' }));
  assert.deepEqual(await page.evaluate('drags'), ['pointer', 'Native card']);
  await page.evaluate(`document.body.insertAdjacentHTML('afterbegin', '<select><option>One<option>Two<option>Three</select>')`);
  await around('select', action('select', { target: 'select', values: 'Two' }));
  // The list that Chrome draws itself.
  await around('open the list', action('click', { target: 'select' }));
  await around('press', action('press', { keys: 'ArrowDown' }));
  await around('press', action('press', { keys: 'Enter' }));
  // On macOS the list belongs to the system, and no key that comes through Chrome reaches it. browser_select does not need it.
  assert.equal(await page.evaluate('document.querySelector("select").value'), process.platform === 'darwin' ? 'Two' : 'Three');
  // In a covered window too, the page sees itself as focused and gets frames.
  assert.deepEqual(await page.evaluate(`Promise.race([
    new Promise((resolve) => requestAnimationFrame(() => resolve([document.hasFocus(), document.visibilityState]))),
    new Promise((resolve) => setTimeout(resolve, 5_000, 'no frame')),
  ])`), [true, 'visible']);
  return space;
}

test('a Person who types in another window of the browser gets the focus back after each action of the Agent', async (t) => {
  await withHarness({}, async (harness) => {
    if (!desktop) {
      await agentWork(harness, (_name, action) => action);
      return;
    }
    const { own, windowId } = await ownWindow(harness);
    const person = typist(own);
    await person.start();
    await person.allArrive('Before the Agent works');
    const space = await agentWork(harness, async (name, action) => {
      await person.during(action);
      // Chrome takes the focus at each press. It has to come back, and stay.
      await delay(300);
      await hasFocus(harness, windowId, `After "${name}" the Person should have the focus`);
      await person.allArrive(`After "${name}"`);
    });
    t.diagnostic(`${await person.lost()} letters were lost while the focus was on its way back`);

    // A Person who goes to the Space stays there.
    await focusWindow(harness, space.windowId);
    await space.action('click', { target: '#pointer' });
    await delay(500);
    assert.equal((await harness.person.window(space.windowId)).focused, true);
  });
});

test('a Person who goes on typing after a pause loses at most their first letter', async () => {
  if (!desktop) return;
  await withHarness({}, async (harness) => {
    const { own } = await ownWindow(harness);
    const space = await openPage(harness, 'While they paused', `${harness.urls.main}/input.html`);
    const person = typist(own);
    await person.start();
    // A key just before the click lets the click take the focus on Wayland too.
    await person.allArrive('Before the click');
    await space.action('click', { target: '#other' });
    // Longer than Chrome needs to give the focus back without a key, where it can.
    await delay(1_500);
    await person.letters(1);
    await delay(300);
    await person.allArrive('After the first letter');
    assert.equal(await space.page.evaluate('document.querySelector("#other").value'), '');
  });
});

test('a Person who uses the Space after a click of the Agent stays there when they type', async () => {
  if (!desktop) return;
  await withHarness({}, async (harness) => {
    const { windowId, goTo } = await ownWindow(harness);
    const worker = await extensionWorker(harness);
    const space = await openPage(harness, 'They stay', `${harness.urls.main}/input.html`);
    const toggle = () => worker.evaluate(`chrome.tabs.get(${space.tabId}).then((tab) => chrome.commands.onCommand.dispatch('toggle-control', tab))`);
    const beside = { x: 300, y: 300 };
    for (const [name, use] of [
      ['took over and gave back', async () => {
        for (const wanted of ['USER_CONTROL', 'AGENT_CONTROL']) {
          await toggle();
          await waitFor(async () => (await space.readSpace())?.control, (control) => control === wanted, `The shortcut should lead to ${wanted}`);
        }
      }],
      ['clicked in the page', () => space.page.click(beside)],
    ] as const) {
      await goTo();
      await space.action('click', { target: '#other' });
      // Where Chrome cannot give the focus back by itself, it stays in the Space.
      await delay(1_000);
      await focusWindow(harness, space.windowId);
      await space.page.moveMouse(beside);
      await use();
      await delay(100);
      for (let key = 0; key < 3; key++) {
        await typeLetter();
        await delay(300);
      }
      assert.equal((await harness.person.window(windowId)).focused, false, `The Person ${name}, and should still be in the Space`);
    }
  });
});

test('a Person who goes to the Space while the Agent clicks steadily stays there', async () => {
  if (!desktop) return;
  await withHarness({}, async (harness) => {
    const { windowId } = await ownWindow(harness);
    const { agent, space } = await steadyAgent(harness);
    await agent.clicks(3);
    await agent.between(async () => {
      await hasFocus(harness, windowId);
      await focusWindow(harness, space.windowId);
    });
    for (let click = 0; click < 8; click++) {
      await agent.clicks(1);
      assert.equal((await harness.person.window(space.windowId)).focused, true, 'The Person should still be in the Space');
    }
    await agent.stop();
  });
});

test('a Person who goes to another program while the Agent clicks steadily types nothing into the window they left', async (t) => {
  if (!desktop) return;
  await withHarness({}, async (harness) => {
    const editor = await otherProgram(t, `${harness.urls.main}/notes.html`);
    const { own, windowId, goTo } = await ownWindow(harness);
    const person = typist(own);
    await person.start();
    const { agent } = await steadyAgent(harness);
    await agent.clicks(3);
    let before = 0;
    await agent.between(async () => {
      await hasFocus(harness, windowId);
      await goToProgram(editor);
      before = await letterCount(own);
    });
    await person.during(agent.clicks(8));
    await agent.stop();
    // Keys arrive in order. So once a letter typed in the own window is there, no earlier one is still on its way.
    await goTo();
    assert.equal(await letterCount(own), before + 1);
  });
});

test('a Person who types in another program while the Agent works loses no letter on Wayland', async (t) => {
  if (!desktop) return;
  await withHarness({}, async (harness) => {
    const editor = await otherProgram(t, `${harness.urls.main}/notes.html`);
    const person = typist(editor);
    await person.start();
    await person.allArrive('Before the Agent works');
    await agentWork(harness, (_name, action) => person.during(action));
    await delay(300);
    // On X11 the window manager follows Chrome, which asks for the focus at each press since 150.
    if (platform === 'x11') t.diagnostic(`${await person.lost()} letters were lost`);
    else assert.equal(await person.lost(), 0);
  });
});

/** A browser of its own is another program for the compositor, and can say what arrived in it. */
async function otherProgram(t: TestContext, url: string) {
  const directory = await mkdtemp('/tmp/bp-e2e-other-');
  const log = await open(join(directory, 'log'), 'w');
  const browser = new ChromePipe(process.env.E2E_CHROME_BIN ?? 'google-chrome', [
    `--user-data-dir=${join(directory, 'profile')}`, '--remote-debugging-pipe', '--no-first-run', '--no-default-browser-check',
    '--password-store=basic', '--disable-dev-shm-usage', '--disable-breakpad', '--window-size=1280,900', `--ozone-platform=${platform}`,
    ...(process.env.E2E_CHROME_NO_SANDBOX === '1' ? ['--no-sandbox'] : []), 'about:blank',
  ], { ...process.env, HOME: directory }, directory, log.fd);
  t.after(async () => {
    await browser.stop();
    await log.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  });
  const page = await browser.open(url);
  await page.command('Page.bringToFront');
  await page.evaluate('document.querySelector("textarea").focus()');
  // A new window gets the focus by itself, but not at once.
  await soon(() => page.evaluate<boolean>('document.hasFocus()'));
  await goToProgram(page);
  return page;
}

/** The Person goes to a program that is already open. */
const goToProgram = (page: Awaited<ReturnType<ChromePipe['open']>>) =>
  settle(page, () => page.evaluate<boolean>('document.hasFocus()'), () => platform === 'wayland' ? switchWaylandWindow() : page.command('Page.bringToFront'));
