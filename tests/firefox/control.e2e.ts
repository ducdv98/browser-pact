import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { SpaceSummary } from '../../shared/protocol.ts';
import { centre } from './control-fixture.ts';
import { setup } from './setup.ts';
import type { Setup } from './setup.ts';

type Agent = Setup['agent'];

async function refuses(agent: Agent, name: string, args: Record<string, unknown>, error: RegExp) {
  const reply = await agent.call(name, args);
  assert.equal(reply.isError, true, `${name}: ${reply.text}`);
  assert.match(reply.text, error);
}

const space = async ({ call }: Setup) => (await call<{ spaces: SpaceSummary[] }>('spaces_list')).spaces[0];

/** The Person's ways to use the Dock. */
function dock({ person, site }: Setup) {
  return {
    /** While the Agent drives, Tab leads through the Dock's buttons. */
    async byKeyboard(tabs: number) {
      // A new window can have the keyboard focus on the browser's own controls. A click on the page takes it there.
      await person.click({ x: site.view().x + 800, y: site.view().y + 200 });
      for (let tab = 0; tab < tabs; tab++) await person.press('Tab');
      await person.press('Return');
    },
    /** Stop, the last button, in the corner. */
    async clickStop() {
      const { x, y, width, height } = site.view();
      await person.click({ x: x + width - 45, y: y + height - 30 });
    },
    /** Give back, the first button of the Dock once the page is the Person's. */
    async clickGiveBack() {
      // The Dock moves in for a moment when its text changes.
      await delay(300);
      const { x, y, height } = site.view();
      await person.click({ x: x + await site.dockLeft() + 75, y: y + height - 30 });
    },
  };
}

const takeOverShortcut = ({ person }: Setup) => person.press('Alt_L', 'Shift_L', 'k');

/** A navigation that waits for an element that never comes, so it is at work when the Person acts. */
function endlessNavigation({ agent, site, space }: Setup) {
  return agent.call('browser_navigate', { tabId: space.tabId, url: site.url, waitFor: '#never' });
}

async function clickReaches(s: Setup) {
  s.site.log.length = 0;
  await s.person.click(centre(s.site.place('button')));
  return (await s.site.settled()).log.includes('top click');
}

test('Take over cancels and refuses the Agent’s commands, and only the Person ends it', { timeout: 120_000 }, async (t) => {
  const s = await setup(t);
  const { spaceId, tabId } = s.space;
  const other = await s.harness.agent('Other');
  const pending = endlessNavigation(s);
  await delay(1_000);
  await s.site.shield('up');
  await takeOverShortcut(s);
  const cancelled = await pending;
  assert.equal(cancelled.isError, true);
  assert.match(cancelled.text, /^USER_IN_CONTROL:/);
  await s.site.shield('down');
  assert.partialDeepStrictEqual(await space(s), { control: 'USER_CONTROL', userReason: 'takeover' });

  for (const [name, args] of [
    ['browser_navigate', { tabId, url: s.site.url + 'refused' }],
    ['browser_snapshot', { tabId }],
    ['browser_frames', { tabId }],
    ['browser_tabs', { action: 'new', spaceId }],
    ['browser_tabs', { action: 'close', tabId }],
    ['spaces_rename', { spaceId, name: 'Mine' }],
    ['spaces_close', { spaceId }],
    ['space_resume', { spaceId }],
    ['space_claim', { spaceId }],
    ['space_release', { spaceId }],
    ['space_handoff', { spaceId, reason: 'Sign in' }],
  ] as const) await refuses(s.agent, name, args, /^USER_IN_CONTROL:/);
  await refuses(other, 'space_claim', { spaceId }, /^USER_IN_CONTROL:/);
  assert.partialDeepStrictEqual(await s.call('space_wait_for_control', { spaceId, timeoutMs: 1_000 }), { inControl: false });
  assert.equal(await clickReaches(s), true, 'the Person has the page');

  const waiting = s.call('space_wait_for_control', { spaceId, timeoutMs: 20_000 });
  await dock(s).clickGiveBack();
  assert.partialDeepStrictEqual(await waiting, { inControl: true });
  await s.site.shield('up');
  assert.equal(await clickReaches(s), false, 'the Shield is back');

  // The Dock's own Take over, and the shortcut gives back.
  await dock(s).byKeyboard(1);
  await s.site.shield('down');
  assert.equal((await space(s)).userReason, 'takeover');
  await takeOverShortcut(s);
  await s.site.shield('up');
  assert.equal((await space(s)).control, 'AGENT_CONTROL');
});

test('Pause holds the Agent’s commands, a page read included, until Resume', { timeout: 120_000 }, async (t) => {
  const s = await setup(t);
  const { tabId } = s.space;
  await s.call('browser_snapshot', { tabId });
  await dock(s).byKeyboard(2); // Pause
  await delay(500);
  assert.equal((await space(s)).control, 'AGENT_PAUSED');
  assert.equal(await clickReaches(s), false, 'the Shield stays up while the Agent is paused');

  let done = 0;
  const count = <T>(promise: Promise<T>) => promise.finally(() => { done += 1; });
  const read = count(s.call<string>('browser_snapshot', { tabId }));
  const frames = count(s.call('browser_frames', { tabId }));
  const navigation = count(s.call('browser_navigate', { tabId, url: s.site.url + '?after' }));
  await delay(2_000);
  assert.equal(done, 0, 'a command ran during the pause');
  assert.equal(s.site.state().shield, 'up');

  await dock(s).byKeyboard(0); // Resume, where the focus stayed in the Dock
  assert.match(await read, /Button/);
  assert.ok((await frames).frames.length >= 4);
  assert.partialDeepStrictEqual(await navigation, { loaded: true });
  assert.equal((await space(s)).control, 'AGENT_CONTROL');
});

test('Stop ends the Agent’s task: commands are cancelled and refused until it claims the Space again', { timeout: 120_000 }, async (t) => {
  const s = await setup(t);
  const { spaceId, tabId } = s.space;
  const pending = endlessNavigation(s);
  await delay(1_000);
  await s.site.shield('up');
  await dock(s).clickStop();
  const cancelled = await pending;
  assert.equal(cancelled.isError, true);
  assert.match(cancelled.text, /^STOPPED:/);
  await s.site.shield('down');
  assert.equal((await space(s)).control, 'STOPPED');
  await refuses(s.agent, 'browser_snapshot', { tabId }, /^STOPPED:/);
  await refuses(s.agent, 'browser_navigate', { tabId, url: s.site.url }, /^STOPPED:/);
  await refuses(s.agent, 'space_resume', { spaceId }, /^(STOPPED|NOT_OWNER):/);
  await takeOverShortcut(s);
  assert.equal((await space(s)).control, 'STOPPED', 'the shortcut does not give a stopped task back');
  assert.equal(await clickReaches(s), true);
  assert.partialDeepStrictEqual(await s.call('space_claim', { spaceId }), { control: 'AGENT_CONTROL' });
  await s.site.shield('up');
});

test('Hand-off, status, error and release reach the Person’s Dock and the Space', { timeout: 120_000 }, async (t) => {
  const s = await setup(t);
  const { spaceId, tabId } = s.space;
  await s.call('space_status', { spaceId, text: 'Filling the form' });
  assert.equal((await space(s)).statusText, 'Filling the form');

  await s.call('space_handoff', { spaceId, reason: 'Sign in, please' });
  await s.site.shield('down');
  assert.partialDeepStrictEqual(await space(s), { userReason: 'handoff', actionRequired: 'Sign in, please' });
  await refuses(s.agent, 'browser_snapshot', { tabId }, /^USER_IN_CONTROL:/);
  assert.equal(await clickReaches(s), true);
  const waiting = s.call('space_wait_for_control', { spaceId, timeoutMs: 20_000 });
  await dock(s).clickGiveBack();
  assert.partialDeepStrictEqual(await waiting, { inControl: true });
  await s.site.shield('up');

  await s.call('space_handoff', { spaceId, reason: 'Check this' });
  await s.site.shield('down');
  assert.partialDeepStrictEqual(await s.call('space_resume', { spaceId }), { control: 'AGENT_CONTROL' });
  await s.site.shield('up');

  await s.call('space_mark_error', { spaceId, message: 'The form refused the address' });
  assert.equal((await space(s)).error, 'The form refused the address');
  await dock(s).byKeyboard(1); // Dismiss, the only button
  await delay(300);
  assert.equal((await space(s)).error, null);

  await s.call('space_release', { spaceId });
  await s.site.shield('down');
  assert.equal(await clickReaches(s), true);
  await s.call('space_claim', { spaceId });
  await s.site.shield('up');
});
