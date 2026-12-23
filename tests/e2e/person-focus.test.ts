import assert from 'node:assert/strict';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { ChromePipe } from './chrome-pipe.ts';
import { waitFor } from './g1-tools.ts';
import { openPage } from './g2-tools.ts';
import { focusWindow } from './g3-tools.ts';
import type { Harness } from './g3-tools.ts';
import { withHarness } from './harness.ts';
import { switchWaylandWindow, typeLetter } from './wayland-keyboard.ts';

const platform = process.env.E2E_OZONE_PLATFORM;
// In headless Chrome and on macOS nothing takes the focus from the Person; the Agent's part still runs there.
const desktop = process.env.E2E_HEADLESS !== '1' && (platform === 'x11' || platform === 'wayland');

/** The page of the Person, and what they type in it through the display server. */
function typist(page: { evaluate<T>(expression: string): Promise<T> }) {
  let sent = 0;
  const arrived = () => page.evaluate<number>('document.querySelector("textarea").value.length');
  const letters = async (count: number) => {
    for (let index = 0; index < count; index++) {
      await typeLetter();
      sent++;
      await delay(80);
    }
  };
  return {
    /** Mutter drops keys of a keyboard that was only just plugged in. */
    async ready() {
      await waitFor(async () => {
        await typeLetter();
        await delay(200);
        return arrived();
      }, (count) => count > 0, 'The first letter should arrive');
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
  assert.equal(await page.evaluate('document.querySelector("select").value'), 'Three');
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
    const own = await harness.person.open(`${harness.urls.main}/notes.html`);
    const windowId = await harness.person.extension.evaluate<number>(
      'chrome.tabs.query({}).then((tabs) => tabs.find(({ url }) => url.endsWith("/notes.html")).windowId)');
    await own.command('Page.bringToFront');
    await focusWindow(harness, windowId);
    await own.evaluate('document.querySelector("textarea").focus()');
    const person = typist(own);
    await person.ready();
    await person.allArrive('Before the Agent works');
    const space = await agentWork(harness, async (name, action) => {
      await person.during(action);
      // Chrome takes the focus at each press. It has to come back, and stay.
      await delay(300);
      await waitFor(() => harness.person.window(windowId), ({ focused }) => focused, `After "${name}" the Person should have the focus`);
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

test('a Person who types in another program while the Agent works loses no letter on Wayland', async (t) => {
  if (!desktop) return;
  await withHarness({}, async (harness) => {
    const editor = await otherProgram(t, `${harness.urls.main}/notes.html`);
    const person = typist(editor);
    await person.ready();
    await person.allArrive('Before the Agent works');
    await agentWork(harness, (_name, action) => person.during(action));
    await delay(300);
    // On X11 the window manager follows Chrome, which asks for the focus at each press since 151.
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
  await waitFor(async () => {
    if (await page.evaluate('document.hasFocus()')) return true;
    if (platform === 'wayland') await switchWaylandWindow();
    await delay(300);
    return page.evaluate('document.hasFocus()');
  }, Boolean, 'The other program should have the focus');
  await page.evaluate('document.querySelector("textarea").focus()');
  return page;
}
