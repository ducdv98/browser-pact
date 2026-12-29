import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { SpaceSummary, TabSummary } from '../../shared/protocol.ts';
import { firefoxHarness } from './harness.ts';
import { readPng } from './png.ts';
import { firefoxPerson } from './person.ts';
import { until } from '../unit/firefox-fixture.ts';

const PAGE = `<title>capture</title>
<style>
  body { margin: 0; height: 3000px; background: rgb(10, 120, 40); }
  #box { position: absolute; left: 100px; top: 60px; width: 80px; height: 40px; background: rgb(200, 10, 220); }
  #foot { position: fixed; left: 0; bottom: 0; width: 100%; height: 90px; background: rgb(20, 30, 250); }
  #own { position: fixed; inset: auto; left: 20px; top: 200px; width: 60px; height: 60px; margin: 0; border: 0; padding: 0;
    background: rgb(250, 200, 0); }
  #deep { position: absolute; left: 0; top: 2900px; width: 100px; height: 100px; background: rgb(250, 0, 0); }
</style>
<div id="box"></div><div id="deep"></div><div id="foot"></div><div id="own" popover="manual"></div>
<script>own.showPopover()</script>`;

/** A page of noise, whose PNG is far over what one message between the processes holds. */
const NOISE = `<title>noise</title><body style="margin:0"><canvas id=noise width=1200 height=2400 style="display:block"></canvas><script>
  const context = noise.getContext('2d');
  const image = context.createImageData(1200, 2400);
  for (let at = 0; at < image.data.length; at += 65536) crypto.getRandomValues(image.data.subarray(at, at + 65536));
  for (let at = 3; at < image.data.length; at += 4) image.data[at] = 255;
  context.putImageData(image, 0, 0);
</script>`;

/** A long page of noise, whose capture takes a few seconds. It tells the server what reaches it of the Person's input. */
const SLOW = `<title>slow</title><body style="margin:0;height:8000px"><script>
  const noise = document.createElement('canvas');
  noise.width = noise.height = 1024;
  const context = noise.getContext('2d');
  const image = context.createImageData(1024, 1024);
  for (let at = 0; at < image.data.length; at += 65536) crypto.getRandomValues(image.data.subarray(at, at + 65536));
  for (let at = 3; at < image.data.length; at += 4) image.data[at] = 255;
  context.putImageData(image, 0, 0);
  document.body.style.backgroundImage = 'url(' + noise.toDataURL() + ')';
  for (const type of ['pointerdown', 'mousedown', 'mouseup', 'click', 'keydown', 'keypress', 'keyup', 'wheel']) {
    addEventListener(type, () => fetch('/reached?' + type), true);
  }
</script>`;

const GREEN = [10, 120, 40];
const BOX = [200, 10, 220];
const FOOT = [20, 30, 250];
const OWN = [250, 200, 0];

function near(actual: number[], expected: number[], message: string) {
  assert.ok(actual.every((value, index) => Math.abs(value - expected[index]) <= 3), `${message}: ${actual} is not ${expected}`);
}

async function setup(t: TestContext) {
  let size = '';
  const reached: string[] = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url!, 'http://site');
    if (url.pathname === '/reached') {
      reached.push(url.search.slice(1));
      response.writeHead(204).end();
    } else if (url.pathname === '/size') {
      size = url.search.slice(1);
      response.writeHead(204).end();
    } else {
      response.writeHead(200, { 'Content-Type': 'text/html' }).end(url.pathname === '/noise' ? NOISE
        : url.pathname === '/slow' ? SLOW
        : url.pathname === '/huge' ? PAGE.replace('height: 3000px', 'height: 200000px')
        : url.pathname === '/alert' ? '<title>alert</title><script>setTimeout(() => alert("Wait"), 1000)</script>'
        : `${PAGE}<script>setInterval(() => fetch('/size?' + innerWidth + 'x' + innerHeight), 100)</script>`);
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const url = `http://127.0.0.1:${address.port}/`;
  const harness = await firefoxHarness(t);
  const agent = await harness.agent('Owner');
  async function call<T = any>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const reply = await agent.call(name, args);
    assert.equal(reply.isError, false, `${name}: ${reply.text}`);
    return JSON.parse(reply.text) as T;
  }
  const space = await call<SpaceSummary & { tabId: number }>('spaces_create', { name: 'Capture', url });
  async function shot(args: Record<string, unknown> = {}) {
    const reply = await agent.call('browser_screenshot', { tabId: space.tabId, format: 'png', ...args });
    assert.equal(reply.isError, false, reply.text);
    const image = reply.content.find(({ type }) => type === 'image');
    const meta = JSON.parse(reply.content.findLast(({ type }) => type === 'text')!.text!);
    const bytes = image ? Buffer.from(image.data!, 'base64') : await readFile(meta.savedTo);
    return { meta, bytes, mimeType: meta.mimeType as string };
  }
  return { url, reached, harness, agent, call, space, shot, view: () => size.split('x').map(Number) };
}

test('A screenshot shows the page without the overlay unless asked, and hides nothing of the page', { timeout: 90_000 }, async (t) => {
  const s = await setup(t);
  const plain = await s.shot();
  assert.equal(plain.mimeType, 'image/png');
  assert.equal(plain.meta.fullPage, false);
  assert.equal(plain.meta.scale, 1);
  const image = readPng(plain.bytes);
  const [width, height] = s.view();
  assert.deepEqual([image.width, image.height], [width, height]);
  assert.deepEqual(plain.meta.viewport, { width, height });
  assert.deepEqual(plain.meta.contentSize.height, 3000);
  near(image.at(5, 5), GREEN, 'the page');
  near(image.at(140, 80), BOX, 'its box');
  near(image.at(50, 230), OWN, 'its own popover');
  // The Dock is at the foot of the view, and the field of the Agent at its edge. Neither is in the image.
  for (let x = 2; x < width - 20; x += 7) {
    for (const y of [height - 60, height - 31, height - 4]) near(image.at(x, y), FOOT, `the foot at ${x},${y}`);
  }

  const covered = readPng((await s.shot({ includeOverlay: true })).bytes);
  const differs = () => {
    for (let x = 2; x < width - 20; x += 7) {
      if (covered.at(x, height - 31).some((value, index) => Math.abs(value - FOOT[index]) > 30)) return true;
    }
    return false;
  };
  assert.ok(differs(), 'with includeOverlay the Dock is in the image');
  // The overlay is back for the Person.
  const again = readPng((await s.shot()).bytes);
  near(again.at(140, 80), BOX, 'the box');
});

test('Screenshots take the full page, a target, each format and a higher pixel density', { timeout: 90_000 }, async (t) => {
  const s = await setup(t);
  const full = await s.shot({ fullPage: true });
  const image = readPng(full.bytes);
  assert.equal(image.height, 3000);
  assert.equal(full.meta.fullPage, true);
  near(image.at(50, 2950), [250, 0, 0], 'far down');

  await s.call('browser_scroll', { tabId: s.space.tabId, deltaY: 20 });
  const clipped = await s.shot({ target: '#box' });
  const box = readPng(clipped.bytes);
  assert.deepEqual([box.width, box.height], [80, 40]);
  assert.deepEqual(clipped.meta.clip, { width: 80, height: 40 });
  near(box.at(2, 2), BOX, 'the target');
  near(box.at(77, 37), BOX, 'the target');

  const jpeg = await s.shot({ format: 'jpeg', quality: 40 });
  assert.equal(jpeg.mimeType, 'image/jpeg');
  assert.equal(jpeg.bytes.subarray(0, 2).toString('hex'), 'ffd8');
  const webp = await s.shot({ format: 'webp' });
  assert.equal(webp.mimeType, 'image/webp');
  assert.equal(webp.bytes.toString('latin1', 8, 12), 'WEBP');

  const folder = await mkdtemp(join(tmpdir(), 'bp-shot-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, 'saved.png');
  const saved = await s.shot({ path });
  assert.equal(saved.meta.savedTo, path);
  assert.ok((await readFile(path)).equals(saved.bytes));

  await s.call('browser_emulate', { tabId: s.space.tabId, width: 600, height: 500, deviceScaleFactor: 2 });
  const sharp = await s.shot({ hiDpi: true });
  assert.equal(sharp.meta.scale, 2);
  assert.deepEqual([readPng(sharp.bytes).width, readPng(sharp.bytes).height], [1200, 1000]);
  const soft = readPng((await s.shot()).bytes);
  assert.deepEqual([soft.width, soft.height], [600, 500]);
});

test('A screenshot larger than one message arrives whole', { timeout: 90_000 }, async (t) => {
  const s = await setup(t);
  await s.call('browser_navigate', { tabId: s.space.tabId, url: s.url + 'noise' });
  const large = await s.shot({ fullPage: true });
  assert.ok(large.bytes.length > 6 * 1024 * 1024, `${large.bytes.length} bytes`);
  assert.equal(large.meta.bytes, large.bytes.length);
  const image = readPng(large.bytes);
  assert.equal(image.height, 2400);
});

test('Screenshots reach only managed tabs of the own Space, and nothing while the Person has control', { timeout: 90_000 }, async (t) => {
  const s = await setup(t);
  async function refuses(agent: typeof s.agent, args: Record<string, unknown>, error: RegExp) {
    const reply = await agent.call('browser_screenshot', { format: 'png', ...args });
    assert.equal(reply.isError, true, reply.text);
    assert.match(reply.text, error);
    assert.deepEqual(reply.content.filter(({ type }) => type === 'image'), []);
  }
  await refuses(await s.harness.agent('Other'), { tabId: s.space.tabId }, /^NOT_OWNER:/);

  await s.call('browser_navigate', { tabId: s.space.tabId, url: s.url + 'alert' });
  await new Promise((resolve) => setTimeout(resolve, 2_000));
  await refuses(s.agent, { tabId: s.space.tabId }, /^ELEMENT_NOT_ACTIONABLE: A JavaScript dialog/);
  await s.call('browser_dialog', { tabId: s.space.tabId, accept: true });
  await s.call('browser_navigate', { tabId: s.space.tabId, url: s.url });

  // A tab behind the selected one is captured too.
  const tab = await s.call<TabSummary>('browser_tabs', { action: 'new', spaceId: s.space.spaceId, url: s.url });
  assert.ok((await s.shot()).bytes.length);
  await s.call('browser_tabs', { action: 'close', tabId: tab.tabId });

  await s.harness.openPersonTab(async () => {
    const { tabs } = await s.call<{ tabs: TabSummary[] }>('browser_tabs', { action: 'list', spaceId: s.space.spaceId });
    const person = tabs.find(({ openedBy }) => openedBy === 'user');
    if (!person) return new Promise((resolve) => setTimeout(resolve, 300));
  });
  const { tabs } = await s.call<{ tabs: TabSummary[] }>('browser_tabs', { action: 'list', spaceId: s.space.spaceId });
  const person = tabs.find(({ openedBy }) => openedBy === 'user');
  assert.ok(person, 'The Person has a tab of their own in the Space');
  await refuses(s.agent, { tabId: person.tabId }, /^TAB_NOT_MANAGED:/);

  // A new tab can have the keyboard focus on the browser's own controls. A click on the page takes it there.
  const keyboard = firefoxPerson(t);
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  await keyboard.click({ x: 640, y: 450 });
  await keyboard.press('Alt_L', 'Shift_L', 'k');
  await until(async () => (await s.call<{ spaces: SpaceSummary[] }>('spaces_list')).spaces[0].control === 'USER_CONTROL' || undefined,
    'the Person to have control', t.signal);
  await refuses(s.agent, { tabId: s.space.tabId }, /^USER_IN_CONTROL:/);
});

/** Starts a capture that lasts, and gives the Person the keyboard on its page. */
async function slowCapture(s: Awaited<ReturnType<typeof setup>>, t: TestContext) {
  await s.call('browser_navigate', { tabId: s.space.tabId, url: s.url + 'slow' });
  const person = firefoxPerson(t);
  await delay(1_000);
  await person.click({ x: 640, y: 450 });
  await delay(500);
  s.reached.length = 0;
  const state = { finished: false };
  const reply = s.agent.call('browser_screenshot', { tabId: s.space.tabId, format: 'png', fullPage: true })
    .finally(() => { state.finished = true; });
  await delay(400);
  assert.equal(state.finished, false, 'the capture is under way');
  return { person, reply, state };
}

test('Take over during a capture gives the Agent nothing of it', { timeout: 120_000 }, async (t) => {
  const s = await setup(t);
  const { person, reply } = await slowCapture(s, t);
  await person.press('Alt_L', 'Shift_L', 'k');
  // A capture that had ended before the Take over would have given its image.
  const result = await reply;
  assert.equal(result.isError, true, result.text);
  assert.match(result.text, /^USER_IN_CONTROL:/);
  assert.deepEqual(result.content.filter(({ type }) => type === 'image'), []);
});

test('The Shield stays up during a capture, which hides the overlay', { timeout: 120_000 }, async (t) => {
  const s = await setup(t);
  const { person, reply, state } = await slowCapture(s, t);
  for (let time = 0; time < 3; time++) {
    await person.click({ x: 500, y: 400 });
    await person.press('a');
  }
  assert.equal(state.finished, false, 'the Person acted while the capture was under way');
  const result = await reply;
  assert.equal(result.isError, false, result.text);
  await delay(500);
  assert.deepEqual(s.reached, []);
});

test('The overlay comes back after a capture that fails', { timeout: 90_000 }, async (t) => {
  const s = await setup(t);
  await s.call('browser_navigate', { tabId: s.space.tabId, url: s.url + 'huge' });
  await delay(1_000);
  const failed = await s.agent.call('browser_screenshot', { tabId: s.space.tabId, format: 'png', fullPage: true });
  assert.equal(failed.isError, true, failed.text);
  await delay(500);
  const [width, height] = s.view();
  const covered = readPng((await s.shot({ includeOverlay: true })).bytes);
  let differs = false;
  for (let x = 2; x < width - 20; x += 7) {
    differs ||= covered.at(x, height - 31).some((value, index) => Math.abs(value - FOOT[index]) > 30);
  }
  assert.ok(differs, 'the Dock is there again');
});
