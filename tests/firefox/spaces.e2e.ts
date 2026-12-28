import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SpaceSummary, TabSummary } from '../../shared/protocol.ts';
import { switchWaylandWindow, tapWaylandKey } from '../e2e/wayland-keyboard.ts';
import { until } from '../unit/firefox-fixture.ts';
import { firefoxHarness } from './harness.ts';

type Agent = Awaited<ReturnType<Awaited<ReturnType<typeof firefoxHarness>>['agent']>>;

async function call<T>(agent: Agent, name: string, args: Record<string, unknown> = {}): Promise<T> {
  const reply = await agent.call(name, args);
  assert.equal(reply.isError, false, `${name}: ${reply.text}`);
  return JSON.parse(reply.text) as T;
}

async function refuses(agent: Agent, name: string, args: Record<string, unknown>, error: RegExp) {
  const reply = await agent.call(name, args);
  assert.equal(reply.isError, true, `${name}: ${reply.text}`);
  assert.match(reply.text, error);
}

test('Firefox startup failure reaches the Agent as the tool error', { timeout: 20_000 }, async (t) => {
  const harness = await firefoxHarness(t, { brokenStart: true });
  const agent = await harness.agent('Startup');
  assert.ok((await agent.tools()).tools.some(({ name }) => name === 'browser_click'));
  await refuses(agent, 'browser_click', { tabId: 1, target: '@1', button: 'left', clickCount: 1 }, /^UNSUPPORTED: .*unavailable in Firefox/i);
  await refuses(agent, 'browser_cdp', { tabId: 1, method: 'Page.getFrameTree' }, /^UNSUPPORTED: .*unavailable in Firefox/i);
  await refuses(agent, 'spaces_list', {}, /^EXTENSION_NOT_CONNECTED: .*Could not start Firefox.*Check the Firefox executable/i);
});

test('two Agents create, find, rename, switch and close Firefox Spaces and navigate only their own tabs', { timeout: 65_000 }, async (t) => {
  const harness = await firefoxHarness(t, { traceCommands: true });
  const owner = await harness.agent('Owner');
  const other = await harness.agent('Other');
  type Space = SpaceSummary & { tabId: number };
  type Spaces = { spaces: SpaceSummary[]; browser: { key: string; name: string } };
  type Tabs = { tabs: TabSummary[] };

  assert.deepEqual(await call<Spaces>(owner, 'spaces_list').then(({ browser, spaces }) => ({ browser, spaces })), {
    browser: { key: 'firefox', name: 'Firefox' }, spaces: [],
  });
  const first = await call<Space>(owner, 'spaces_create', { name: 'First', url: harness.url('/same') });
  const second = await call<Space>(other, 'spaces_create', { name: 'Second', url: harness.url('/same') });
  assert.notEqual(first.windowId, second.windowId);
  assert.notEqual(first.owner, second.owner);
  assert.equal(first.tabs[0].tabId, first.tabId);

  const tab = await call<TabSummary>(owner, 'browser_tabs', { action: 'new', spaceId: first.spaceId });
  assert.notEqual(tab.tabId, first.tabId);
  assert.deepEqual((await call<Tabs>(owner, 'browser_tabs', { action: 'list', spaceId: first.spaceId })).tabs.map(({ tabId }) => tabId),
    [first.tabId, tab.tabId]);

  const before = await harness.commands();
  assert.ok(before.includes('session.new'), before.join(', '));
  await refuses(other, 'browser_tabs', { action: 'list', spaceId: first.spaceId }, /^NOT_OWNER:/);
  await refuses(other, 'spaces_close', { spaceId: first.spaceId }, /^NOT_OWNER:/);
  await refuses(other, 'browser_navigate', { tabId: first.tabId, url: harness.url('/refused') }, /^NOT_OWNER:/);
  await refuses(owner, 'browser_navigate', { tabId: first.tabId, url: harness.url('/refused'), snapshot: true }, /^UNSUPPORTED: .*snapshot.*unavailable in Firefox/i);
  assert.equal(harness.seen.get('/refused'), undefined);
  assert.deepEqual(await harness.commands(), before);

  const navigated = await call(owner, 'browser_navigate', {
    tabId: first.tabId, url: harness.url('/redirect'), waitFor: '#ready',
  });
  assert.deepEqual(navigated, {
    url: harness.url('/destination'), title: 'destination', loaded: true, waitFor: { selector: '#ready', matched: true },
  });
  assert.ok((await harness.commands()).slice(before.length).includes('browsingContext.navigate'));
  const reload = await call<{ url: string; loaded: boolean }>(owner, 'browser_navigate', {
    tabId: first.tabId, reload: true, ignoreCache: true,
  });
  assert.equal(reload.url, harness.url('/destination'));
  assert.equal(reload.loaded, true);
  assert.equal(harness.seen.get('/destination'), 2);
  assert.equal((await call<{ loaded: boolean }>(owner, 'browser_navigate', { tabId: first.tabId, reload: true })).loaded, true);
  assert.equal((await call<Tabs>(other, 'browser_tabs', { action: 'list', spaceId: second.spaceId })).tabs[0].url, harness.url('/same'));

  await call(owner, 'browser_navigate', { tabId: tab.tabId, url: harness.url('/second-tab'), waitUntil: 'none' });
  await until(async () => harness.seen.has('/second-tab') || undefined, 'navigation in the blank tab', t.signal);
  const committed = await call<{ url: string; loaded: boolean }>(owner, 'browser_navigate', {
    tabId: tab.tabId, url: harness.url('/commit'), waitUntil: 'commit', timeoutMs: 4_000,
  });
  assert.equal(committed.url, harness.url('/commit'));
  assert.equal(committed.loaded, false);
  assert.deepEqual(await call(owner, 'browser_tabs', { action: 'select', tabId: first.tabId }), { tabId: first.tabId, active: true });
  assert.deepEqual(await call(owner, 'browser_tabs', { action: 'close', tabId: tab.tabId }), { closed: true });
  await call(owner, 'spaces_rename', { spaceId: first.spaceId, name: 'Renamed' });
  assert.equal((await call<Spaces>(owner, 'spaces_list')).spaces.find(({ spaceId }) => spaceId === first.spaceId)?.name, 'Renamed');
  const switched = await call<{ switched: boolean; note?: string }>(owner, 'spaces_switch', { spaceId: first.spaceId });
  assert.equal(switched.switched, true, switched.note);
  assert.deepEqual(await call(owner, 'spaces_close', { spaceId: first.spaceId }), { closed: true });
  assert.deepEqual((await call<Spaces>(owner, 'spaces_list')).spaces.map(({ spaceId }) => spaceId), [second.spaceId]);
  assert.deepEqual(await call(other, 'spaces_close', { spaceId: second.spaceId }), { closed: true });

  const adoption = await call<Space>(owner, 'spaces_create', { name: 'Adoption', url: harness.url('/adoption') });
  assert.equal((await call<{ switched: boolean }>(owner, 'spaces_switch', { spaceId: adoption.spaceId })).switched, true);
  await harness.openPersonTab(() => until(async () =>
    (await call<Tabs>(owner, 'browser_tabs', { action: 'list', spaceId: adoption.spaceId })).tabs.some(({ openedBy }) =>
      openedBy === 'user') || undefined, 'Firefox to open the Person’s tab', t.signal));
  const personTab = await until(async () =>
    (await call<Tabs>(owner, 'browser_tabs', { action: 'list', spaceId: adoption.spaceId })).tabs.find(({ url }) =>
      url === harness.url('/person-tab')), 'the Person’s unmanaged tab', t.signal);
  assert.equal(personTab.openedBy, 'user');
  assert.equal(personTab.managed, false);
  await refuses(owner, 'browser_navigate', { tabId: personTab.tabId, url: harness.url('/refused') }, /^TAB_NOT_MANAGED:/);
  assert.equal((await call<TabSummary>(owner, 'browser_tabs', { action: 'adopt', tabId: personTab.tabId })).managed, true);
  assert.equal((await call<{ url: string }>(owner, 'browser_navigate', {
    tabId: personTab.tabId, url: harness.url('/adopted'),
  })).url, harness.url('/adopted'));
  await refuses(owner, 'browser_tabs', { action: 'close', tabId: personTab.tabId }, /^TAB_PROTECTED:/);
  assert.partialDeepStrictEqual(await call(owner, 'spaces_close', { spaceId: adoption.spaceId }),
    { closed: false, released: true, keptUserTabs: [personTab.tabId] });
});

test('Firefox window focus on the selected desktop', { timeout: 65_000 }, async (t) => {
  const gnome = process.env.XDG_SESSION_TYPE === 'wayland' && /GNOME/i.test(process.env.XDG_CURRENT_DESKTOP ?? '');
  const configurations = gnome ? [true, false] : [false];
  for (const focusGuard of configurations) await t.test(`guard ${focusGuard ? 'enabled' : 'disabled'}`, async (t) => {
    const harness = await firefoxHarness(t, { focusGuard });
    const agent = await harness.agent('Focus');
    await call(agent, 'spaces_list');
    if (gnome) {
      await until(async () => harness.seen.has('/person') || undefined, 'the Person’s page to load', t.signal);
      if (harness.lastFocus('person') !== 'focused') await switchWaylandWindow();
    }
    await harness.sawFocus();
    if (gnome) await tapWaylandKey();
    const before = gnome ? await harness.focusSetting() : undefined;
    const opening = call(agent, 'spaces_create', { name: 'Focus check', url: harness.url('/space') });
    if (gnome && focusGuard) {
      await Promise.all([opening, until(async () => await harness.focusSetting() === "'strict'" || undefined,
        'the focus guard to acquire a strict lease', t.signal)]);
    } else await opening;
    await until(async () => harness.lastFocus('space') || undefined, 'the Space to report focus', t.signal);
    const { person, space } = await harness.settleFocus();
    if (gnome) {
      await until(async () => await harness.focusSetting() === before || undefined, 'the focus setting to be restored', t.signal);
    }
    assert.ok(person && space);
    t.diagnostic(`Person’s window ${person}. Space window ${space}.`);
    if (!gnome) assert.deepEqual({ person, space }, { person: 'blurred', space: 'focused' });
  });
});
