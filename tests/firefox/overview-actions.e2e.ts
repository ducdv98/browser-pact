import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { SpaceSummary } from '../../shared/protocol.ts';
import { until } from '../unit/firefox-fixture.ts';
import { firefoxHarness } from './harness.ts';
import { firefoxPerson } from './person.ts';

const COLOUR = [230, 20, 200];
const TITLE = 'Spaces · browser-pact';

const xprop = (...args: string[]) => execFileSync('xprop', args, { encoding: 'utf8' });

function overviewWindow() {
  const ids = xprop('-root', '_NET_CLIENT_LIST').match(/0x[0-9a-f]+/g) ?? [];
  return ids.find((id) => xprop('-id', id, '_NET_WM_NAME').includes(TITLE));
}

/** One Agent with a Space whose page is one colour, and the Person at the keyboard. */
async function setup(t: TestContext) {
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html' }).end(`<title>colour</title><body style="background:rgb(${COLOUR})">`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const harness = await firefoxHarness(t);
  const agent = await harness.agent('Claude Code');
  async function call<T = any>(name: string, args: Record<string, unknown> = {}, from = agent): Promise<T> {
    const reply = await from.call(name, args);
    assert.equal(reply.isError, false, `${name}: ${reply.text}`);
    return JSON.parse(reply.text) as T;
  }
  const space = await call<SpaceSummary>('spaces_create', { name: 'Coloured', url: `http://127.0.0.1:${address.port}/` });
  const person = firefoxPerson(t);
  const spaces = async () => (await call<{ spaces: SpaceSummary[] }>('spaces_list')).spaces;
  const control = (expected: SpaceSummary['control']) => until(async () => (await spaces())[0]?.control === expected || undefined,
    `the Space to be ${expected}`, t.signal);
  /** Opens the Overview, and brings its window to the front. */
  async function overview() {
    await delay(500);
    await person.press('Alt_L', 'Shift_L', 'o');
    const id = await until(async () => overviewWindow(), 'the Overview to open', t.signal);
    // Openbox does not always put it in front; the Person's window switcher does.
    if (BigInt(xprop('-root', '_NET_ACTIVE_WINDOW').match(/0x[0-9a-f]+/)![0]) !== BigInt(id)) await person.press('Alt_L', 'Tab');
    await delay(1_000);
  }
  /**
   * Presses Tab so many times from the head of the Overview, then Return. The order is: the three filters, then for each
   * card the card, its main button, Pause if it shows, and its menu.
   */
  async function use(tabs: number) {
    await person.click({ x: 640, y: 130 });
    await delay(300);
    for (let tab = 0; tab < tabs; tab++) await person.press('Tab');
    await person.press('Return');
    await delay(500);
  }
  return { harness, agent, call, space, person, spaces, control, overview, use };
}

test('The Overview shows a preview of each Space, and none of one that the Person has taken over', { timeout: 120_000 }, async (t) => {
  const s = await setup(t);
  // A new window can have the keyboard focus on the browser's own controls. A click on the page takes it there.
  await delay(500);
  await s.person.click({ x: 640, y: 450 });
  await s.person.press('Alt_L', 'Shift_L', 'k');
  await s.control('USER_CONTROL');
  await s.overview();
  await delay(4_000);
  assert.ok((await s.person.find(COLOUR)).count < 100, 'no preview while the Person has control');
  // Hand back to agent
  await s.use(5);
  await s.control('AGENT_CONTROL');
  const preview = await until(async () => {
    const found = await s.person.find(COLOUR);
    return found.count > 1_000 ? found : undefined;
  }, 'the preview to show the page', t.signal);
  assert.ok(preview.width <= 420 && preview.height <= 280, `a preview, not the window: ${preview.width}x${preview.height}`);
});

test('The Overview takes over, gives back, pauses, resumes and stops', { timeout: 120_000 }, async (t) => {
  const s = await setup(t);
  await s.overview();
  await s.use(5);
  await s.control('USER_CONTROL');
  await s.use(5);
  await s.control('AGENT_CONTROL');
  await s.use(6);
  await s.control('AGENT_PAUSED');
  await s.use(5);
  await s.control('AGENT_CONTROL');
  // The menu, then Rename, Open side panel and Stop agent. Assign is not to be had while the Agent drives.
  await s.use(7);
  for (let tab = 0; tab < 3; tab++) await s.person.press('Tab');
  await s.person.press('Return');
  await s.control('STOPPED');
});

test('The Overview creates a Space, assigns one and closes one', { timeout: 150_000 }, async (t) => {
  const s = await setup(t);
  const other = await s.harness.agent('Other');
  await s.call('spaces_list', {}, other);
  await s.overview();
  await s.use(5);
  await s.control('USER_CONTROL');
  // The menu, then Rename and Assign.
  await s.use(6);
  await s.person.press('Tab');
  await s.person.press('Tab');
  await s.person.press('Return');
  await delay(1_000);
  // The dialog starts at Cancel, with the Agents before it, in the order they connected.
  await s.person.press('Shift_L', 'Tab');
  await s.person.press('Return');
  await until(async () => {
    const [space] = await s.spaces();
    return space.ownerName?.startsWith('Other') && space.control === 'AGENT_CONTROL' || undefined;
  }, 'the Space to be assigned', t.signal);
  await s.person.press('n');
  await until(async () => (await s.spaces()).some(({ name }) => name === 'New Space') || undefined, 'a new Space', t.signal);
  // The new window is in front now. The menu of the first card, whose Agent drives again: Rename, Open side panel, Stop
  // agent, Stop and close.
  await s.overview();
  await s.use(7);
  for (let tab = 0; tab < 4; tab++) await s.person.press('Tab');
  await s.person.press('Return');
  await delay(1_000);
  // The dialog starts at Cancel, with "Stop and close" after it.
  await s.person.press('Tab');
  await s.person.press('Return');
  await until(async () => !(await s.spaces()).some(({ name }) => name === 'Coloured') || undefined, 'the Space to close', t.signal);
});
