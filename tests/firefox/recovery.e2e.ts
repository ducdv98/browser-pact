import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { SpaceSummary, TabSummary } from '../../shared/protocol.ts';
import { until } from '../unit/firefox-fixture.ts';
import { controlSite } from './control-fixture.ts';
import { firefoxHarness } from './harness.ts';
import { openOverview } from './overview-window.ts';
import { firefoxPerson } from './person.ts';
import { setup } from './setup.ts';

async function ended(pid: number) {
  await until(async () => {
    try { process.kill(pid, 0); } catch { return true; }
  }, `process ${pid} to exit`, AbortSignal.timeout(10_000));
}

test('with the Session holder gone, commands are refused and no second Firefox is started', { timeout: 90_000 }, async (t) => {
  const s = await setup(t);
  const { holder, browser } = await s.harness.processes();
  const loads = s.harness.seen.get('/person');
  try {
    process.kill(holder, 'SIGKILL');
    await ended(holder);
    for (const [name, args] of [['spaces_list', {}], ['browser_snapshot', { tabId: s.space.tabId }], ['spaces_create', { name: 'Again' }]] as const) {
      const reply = await s.agent.call(name, args);
      assert.equal(reply.isError, true, `${name}: ${reply.text}`);
      assert.match(reply.text, /restart Firefox/i);
    }
    // A new Firefox would have reached the running one, which would show another start page.
    await delay(1_000);
    assert.equal((await s.harness.processes()).browser, browser);
    assert.equal(s.harness.seen.get('/person'), loads);
  } finally {
    // Nothing else ends a Firefox whose holder is gone.
    process.kill(-browser, 'SIGTERM');
    await ended(browser);
  }
});

type Harness = Awaited<ReturnType<typeof firefoxHarness>>;
type Agent = Awaited<ReturnType<Harness['agent']>>;

async function call<T = any>(agent: Agent, name: string, args: Record<string, unknown> = {}) {
  const reply = await agent.call(name, args);
  assert.equal(reply.isError, false, `${name}: ${reply.text}`);
  return (reply.text.startsWith('{') ? JSON.parse(reply.text) : reply.text) as T;
}

async function refused(agent: Agent, name: string, args: Record<string, unknown>, error: RegExp) {
  const reply = await agent.call(name, args);
  assert.equal(reply.isError, true, `${name}: ${reply.text}`);
  assert.match(reply.text, error);
}

/** The Person quits Firefox from one of its windows. */
async function quit(harness: Harness, person: ReturnType<typeof firefoxPerson>) {
  const before = await harness.processes();
  await person.press('Control_L', 'q');
  await ended(before.browser);
  await ended(before.holder);
  return before;
}

const spaces = async (agent: Agent) => (await call<{ spaces: SpaceSummary[] }>(agent, 'spaces_list')).spaces;
const paths = (tabs: TabSummary[]) => tabs.map((tab) => new URL(tab.url!).pathname).sort();

test('after a Firefox restart, Saved Spaces are restored, reclaimed and forgotten as in Chrome', { timeout: 180_000 }, async (t) => {
  const site = await controlSite(t);
  const harness = await firefoxHarness(t);
  const owner = await harness.agent('Claude Code');
  const gone = await harness.agent('Gone');
  const person = firefoxPerson(t);
  const kept = await call<SpaceSummary>(owner, 'spaces_create', { name: 'Kept', url: site.url });
  const second = await call<{ tabId: number }>(owner, 'browser_tabs', { action: 'new', spaceId: kept.spaceId, url: harness.url('/second') });
  await call(owner, 'browser_snapshot', { tabId: second.tabId });
  const other = await call<SpaceSummary>(gone, 'spaces_create', { name: 'Other', url: harness.url('/other') });
  const dropped = await call<SpaceSummary>(gone, 'spaces_create', { name: 'Dropped', url: harness.url('/dropped') });
  await until(async () => harness.seen.get('/dropped'), 'the last page to load', t.signal);
  await delay(1_000);

  const before = await quit(harness, person);

  // The Space of the Agent that asked comes back on its own. The others wait.
  const restored = await until(async () => (await spaces(owner)).find((space) => space.spaceId === kept.spaceId
    && space.tabs.length === 2), 'the Space to be restored', AbortSignal.timeout(30_000));
  assert.notEqual((await harness.processes()).browser, before.browser);
  assert.deepEqual((await spaces(owner)).map((space) => space.name), ['Kept']);
  assert.deepEqual([restored.control, restored.userReason, restored.owner], ['USER_CONTROL', 'released', null]);
  await until(async () => (await spaces(owner))[0].tabs.every((tab) => tab.url !== 'about:blank') || undefined,
    'the restored pages', t.signal);
  assert.deepEqual(paths((await spaces(owner))[0].tabs), paths([{ url: site.url }, { url: harness.url('/second') }] as TabSummary[]));

  const newcomer = await harness.agent('Newcomer');
  for (const { spaceId } of [kept, other]) await refused(newcomer, 'space_claim', { spaceId }, /NOT_OWNER/);
  await call(owner, 'space_claim', { spaceId: kept.spaceId });
  const tab = (await spaces(owner))[0].tabs.find((tab) => new URL(tab.url!).pathname === new URL(site.url!).pathname)!;
  assert.match(await call<string>(owner, 'browser_snapshot', { tabId: tab.tabId }), /button/);

  const overview = await openOverview(t, person);
  // The last element is the Forget of the newest Saved Space. The older one's Restore is three before it.
  await overview.use(9 + 3);
  await until(async () => {
    const reply = await newcomer.call('space_claim', { spaceId: dropped.spaceId });
    return /SPACE_NOT_FOUND/.test(reply.text) || undefined;
  }, 'the Space to be forgotten', t.signal);
  await overview.use(9);
  await until(async () => harness.seen.get('/other')! > 1 || undefined, 'the Person’s restore', t.signal);
  await refused(newcomer, 'space_claim', { spaceId: other.spaceId }, /NOT_OWNER/);
  await call(gone, 'space_claim', { spaceId: other.spaceId });
});

test('after a restart, a taken-over or stopped Space is not reclaimed, and the Person can assign a Saved Space', { timeout: 180_000 }, async (t) => {
  const harness = await firefoxHarness(t);
  const owner = await harness.agent('Claude Code');
  const person = firefoxPerson(t);
  const stopped = await call<SpaceSummary>(owner, 'spaces_create', { name: 'Stopped', url: harness.url('/stopped') });
  const taken = await call<SpaceSummary>(owner, 'spaces_create', { name: 'Taken', url: harness.url('/taken') });
  await until(async () => harness.seen.get('/taken'), 'the last page to load', t.signal);
  const control = (id: number, wanted: string) => until(async () =>
    (await spaces(owner)).find((space) => space.spaceId === id)?.control === wanted || undefined, `${wanted}`, t.signal);
  // Its window is the newest, so it is in front.
  await delay(500);
  await person.press('Alt_L', 'Shift_L', 'k');
  await control(taken.spaceId, 'USER_CONTROL');
  let overview = await openOverview(t, person);
  // The menu of the first card, whose Agent drives: Rename, Open side panel and Stop agent.
  await overview.use(7);
  for (let tab = 0; tab < 3; tab++) await person.press('Tab');
  await person.press('Return');
  await control(stopped.spaceId, 'STOPPED');
  await delay(1_000);

  await quit(harness, person);

  const later = await harness.agent('Later');
  // Nothing opens on its own, and not even the Agent that had them can claim them.
  assert.deepEqual(await spaces(owner), []);
  for (const agent of [owner, later]) {
    for (const { spaceId } of [stopped, taken]) {
      await refused(agent, 'space_claim', { spaceId }, /NOT_OWNER|requires the Person to assign control/);
    }
  }
  assert.deepEqual(await spaces(owner), []);

  overview = await openOverview(t, person);
  // From the end: the Forget and the Restore of the newer Saved Space.
  await overview.useFromEnd(2);
  await until(async () => (await spaces(owner)).some((space) => space.spaceId === taken.spaceId) || undefined,
    'the Person’s restore', t.signal);
  await delay(1_000);
  // The restored window is in front now.
  overview = await openOverview(t, person);
  // The card's menu: Rename, then Assign.
  await overview.use(6);
  await person.press('Tab');
  await person.press('Tab');
  await person.press('Return');
  await delay(1_000);
  // The dialog starts at Cancel, with the Agents before it, in the order they connected.
  await person.press('Shift_L', 'Tab');
  await person.press('Return');
  await until(async () => {
    const [space] = await spaces(later);
    return space?.ownerName?.startsWith('Later') && space.control === 'AGENT_CONTROL' || undefined;
  }, 'the Space to be assigned', t.signal);
});

test('a Broker restart leaves Firefox running and the Agent able to continue', { timeout: 90_000 }, async (t) => {
  const s = await setup(t);
  const before = await s.harness.processes();
  process.kill(before.broker, 'SIGKILL');
  const after = await until(async () => {
    const found = await s.harness.processes();
    return found.broker !== before.broker ? found : undefined;
  }, 'another Broker', t.signal);
  assert.deepEqual([after.browser, after.holder], [before.browser, before.holder]);
  // As after any loss of the connection, the Space is with the Person until the Agent claims it.
  for (let attempt = 0; ; attempt++) {
    const reply = await s.agent.call('space_claim', { spaceId: s.space.spaceId });
    if (!reply.isError) break;
    assert.ok(attempt < 40, reply.text);
    await delay(500);
  }
  await s.call('browser_navigate', { tabId: s.space.tabId, url: s.harness.url('/destination') });
  assert.match(await s.call<string>('browser_snapshot', { tabId: s.space.tabId }), /Page/);
  assert.match(JSON.stringify(await s.call('browser_network', { tabId: s.space.tabId })), /\/destination/);
  assert.equal((await spaces(s.agent))[0].control, 'AGENT_CONTROL');
});
