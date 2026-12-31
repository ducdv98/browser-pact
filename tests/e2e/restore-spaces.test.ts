// Hooks: space-card[data-space-id], space-state, saved-space[data-space-id], saved-name, saved-tab-count,
// saved-restore, saved-forget. Saved tab count is rendered as text (e.g. "3 tabs").
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SpaceSummary, TabSummary } from '../../shared/protocol.ts';
import { expectToolError, toolResult, waitFor } from './g1-tools.ts';
import { center, openPage } from './g2-tools.ts';
import {
  clickAt, extensionWorkerTarget, focusWindow, hook, openOverview, requireOverview, textAt, windows,
} from './g3-tools.ts';
import type { Harness } from './g3-tools.ts';
import { withHarness } from './harness.ts';
import { dockOn } from './person.ts';
import { missingFeature } from './placeholder.ts';

const savedRow = (id: number) => `${hook('saved-space')}[data-space-id="${id}"]`;
const savedPart = (id: number, name: string) => `${savedRow(id)} ${hook(name)}`;

type SavedRecord = {
  id: number;
  reclaim?: { agentKey: string | null; proof: string | null };
  personHeld?: boolean;
  tabs: TabSummary[];
};

function readCheckpoint(harness: Harness) {
  return harness.person.extension.evaluate<{ spaces: SavedRecord[] } | null>(
    "chrome.storage.local.get('spaceCheckpoint').then(result => result.spaceCheckpoint ?? null)",
  );
}

async function requireCheckpoint(harness: Harness, id: number) {
  const saved = await waitFor(
    async () => (await readCheckpoint(harness))?.spaces.find((space) => space.id === id),
    Boolean, 'The Space should reach its checkpoint',
  );
  assert.ok(saved);
  if ('personHeld' in saved) missingFeature('Full Space checkpoint');
  assert.ok(saved.reclaim, 'Every saved Space should have a reclaim record');
}

async function readSpacesAfterReconnect(harness: Harness, ready: (items: SpaceSummary[]) => boolean) {
  return waitFor(async () => {
    const result = await harness.callTool(0, 'spaces_list');
    if (typeof result === 'string' && result.startsWith('EXTENSION_NOT_CONNECTED:')) return null;
    return toolResult<{ spaces: SpaceSummary[] }>(result).spaces;
  }, (items) => items !== null && ready(items), 'The Broker should reconnect with the recovered Spaces');
}

test('a worker restart releases the Shield, reconciles the window and accepts only the original Agent’s claim', async () => {
  await withHarness({ agents: 2 }, async (harness) => {
    const { page, spaceId, tabId, windowId, call } = await openPage(harness, 'Worker recovery',
      `${harness.urls.main}/small-viewport.html`);
    await requireCheckpoint(harness, spaceId);
    const overview = await openOverview(harness);
    const state = `${hook('space-card')}[data-space-id="${spaceId}"] ${hook('space-state')}`;
    await waitFor(() => textAt(overview, state), (value) => value === 'Agent driving', 'Overview should show the initial Owner');
    toolResult(await call('click', { target: '#fixture-button' }));
    const prior = await extensionWorkerTarget(harness);
    assert.ok(prior);
    await harness.person.extension.command('ServiceWorker.enable');
    await harness.person.extension.command('ServiceWorker.stopAllWorkers');
    await waitFor(() => extensionWorkerTarget(harness), (target) => target?.targetId !== prior.targetId,
      'Chrome should stop the original worker');
    // A runtime message wakes the worker even if the Overview has already lost its port.
    await harness.person.extension.evaluate('chrome.runtime.sendMessage({ type: "e2e-wake" }).catch(() => undefined)');
    const recovered = await readSpacesAfterReconnect(harness, (items) => items.some((item) => item.spaceId === spaceId));
    const space = recovered?.find((item) => item.spaceId === spaceId);
    assert.equal(space?.windowId, windowId);
    assert.equal(space?.tabs[0]?.tabId, tabId);
    assert.deepEqual([space?.control, space?.userReason, space?.owner], ['USER_CONTROL', 'released', null]);
    await waitFor(() => textAt(overview, state), (value) => value === 'Idle / No agent', 'The open Overview should reconnect');
    await page.click(await center(page, '#fixture-button'));
    assert.equal(await page.evaluate("document.querySelector('output').value"), '2');

    expectToolError(await harness.callTool(1, 'space_claim', { spaceId }), 'NOT_OWNER');
    toolResult(await harness.callTool(0, 'space_claim', { spaceId }));
    await dockOn(page).button('Take over');
  });
});

test('extension reload adopts matching Chrome tabs and saves a changed Space', async () => {
  await withHarness({}, async (harness) => {
    const original = `${harness.urls.main}/small-viewport.html`;
    const changedUrl = `${original}?changed-in-chrome`;
    const stable = await openPage(harness, 'Still here', original);
    const changed = await openPage(harness, 'Changed tab', original);
    const held = await openPage(harness, 'Changed while held', original);
    await focusWindow(harness, held.windowId);
    await dockOn(held.page).click('Take over');
    await requireOverview(harness);
    // Stage a mismatch in the last saved record while leaving the live Chrome windows intact.
    const snapshot = await waitFor(() => readCheckpoint(harness), (checkpoint) =>
      [stable, changed, held].every(({ spaceId }) => checkpoint?.spaces.some(({ id, tabs, reclaim }) =>
        id === spaceId && tabs[0]?.url === original && Boolean(reclaim?.proof) === (spaceId !== held.spaceId))),
    'Every committed URL and reclaim record should reach storage');
    assert.ok(snapshot);
    for (const { spaceId } of [changed, held]) {
      const entry = snapshot.spaces.find(({ id }) => id === spaceId);
      assert.ok(entry?.tabs.length);
      entry.tabs[0].url = changedUrl;
    }
    await harness.person.extension.evaluate(`chrome.storage.local.set({ spaceCheckpoint: ${JSON.stringify(snapshot)} })`);
    const next = await extensionWorkerTarget(harness);
    assert.ok(next);
    await harness.reloadExtension();
    await waitFor(() => extensionWorkerTarget(harness), (target) => Boolean(target && target.targetId !== next.targetId),
      'Extension reload should replace the worker');
    const overview = await openOverview(harness);
    // The Agent outlives the reload. Its reconnect reopens the Saved Space it still has a proof for, so that
    // Space may leave the Saved Spaces list before the Overview shows it.
    const recovered = await readSpacesAfterReconnect(harness, (items) =>
      [stable, changed].every(({ spaceId }) => items.some((item) => item.spaceId === spaceId)));
    const adopted = recovered?.find(({ spaceId }) => spaceId === stable.spaceId);
    assert.deepEqual([adopted?.windowId, adopted?.userReason], [stable.windowId, 'released']);
    const reopened = recovered?.find(({ spaceId }) => spaceId === changed.spaceId);
    assert.ok(reopened?.windowId);
    assert.notEqual(reopened.windowId, changed.windowId, 'A saved tab URL mismatch should not adopt the live window');
    assert.deepEqual([reopened.name, reopened.userReason, reopened.owner, reopened.tabs.length],
      ['Changed tab', 'released', null, 1]);
    await waitFor(() => harness.person.tabsInWindow(reopened.windowId!), (tabs) => tabs[0]?.url === changedUrl,
      'The reopened Space should load its saved address');
    // Nobody may reclaim a Space the Person held, so it waits for them.
    await waitFor(() => textAt(overview, savedPart(held.spaceId, 'saved-name')), (name) => name === 'Changed while held',
      'A saved tab URL mismatch should leave the Space dormant');
    assert.ok(!recovered?.some(({ spaceId }) => spaceId === held.spaceId));
    for (const { windowId, tabId } of [changed, held]) {
      const live = (await harness.person.tabsInWindow(windowId)).find(({ id }) => id === tabId);
      assert.equal(live?.url, original, 'The unmatched Chrome window should keep its tab');
    }
  });
});

test('Chrome restart leaves Saved Spaces dormant and Restore or Forget acts on the selected entry', async () => {
  await withHarness({}, async (harness) => {
    const firstUrl = `${harness.urls.main}/small-viewport.html`;
    const secondUrl = `${harness.urls.main}/input-next.html`;
    const restored = await openPage(harness, 'Restore this checkout', firstUrl);
    const forgotten = await openPage(harness, 'Forget this checkout', firstUrl);
    await requireCheckpoint(harness, restored.spaceId);
    const managed = toolResult<{ tabId: number }>(await harness.callTool(0, 'browser_tabs', {
      action: 'new', spaceId: restored.spaceId, url: secondUrl,
    }));
    await harness.person.extension.evaluate(`chrome.tabs.update(${restored.tabId}, { active: true })`);
    await focusWindow(harness, restored.windowId);
    await dockOn(restored.page).click('Take over');
    await harness.person.openTab(restored.windowId, 'about:blank');
    await harness.person.extension.evaluate(`chrome.tabs.update(${managed.tabId}, { active: true })`);
    await focusWindow(harness, forgotten.windowId);
    await dockOn(forgotten.page).click('Take over');
    await waitFor(() => readCheckpoint(harness), (checkpoint) =>
      Boolean(checkpoint?.spaces.some(({ id, reclaim, tabs }) => id === restored.spaceId &&
        reclaim?.agentKey === null && tabs.map(({ url }) => url).join() === [firstUrl, secondUrl, 'about:blank'].join() &&
        tabs.some((tab) => tab.tabId === managed.tabId && tab.active)) &&
        checkpoint.spaces.some(({ id, reclaim }) => id === forgotten.spaceId && reclaim?.agentKey === null)),
    'The checkpoint should contain the ordered tabs and cleared reclaim records');

    await harness.restartBrowser();
    const overview = await openOverview(harness);
    for (const entry of [restored, forgotten]) {
      await waitFor(() => textAt(overview, savedPart(entry.spaceId, 'saved-name')), Boolean, 'Show the Saved Space after restart');
    }
    const separators = await overview.evaluate<string[][]>(`[...document.querySelectorAll(${JSON.stringify(hook('saved-space'))})]
      .map(row => {
        const style = getComputedStyle(row);
        return [style.borderTopWidth, style.borderInlineStartWidth, style.borderBottomWidth, style.borderBottomStyle];
      })`);
    assert.deepEqual(separators, [['0px', '0px', '1px', 'solid'], ['0px', '0px', '1px', 'solid']]);
    assert.match(await textAt(overview, savedPart(restored.spaceId, 'saved-tab-count')) ?? '', /\b3\b/);
    const beforeRestore = await windows(harness);
    assert.ok(beforeRestore.every(({ tabs }) => !tabs?.some(({ url }) => url === firstUrl || url === secondUrl)));
    await clickAt(overview, savedPart(forgotten.spaceId, 'saved-forget'));
    await waitFor(() => textAt(overview, savedPart(forgotten.spaceId, 'saved-name')), (value) => value === null, 'Forget removes the entry');
    await clickAt(overview, savedPart(restored.spaceId, 'saved-restore'));
    const items = await readSpacesAfterReconnect(harness, (current) => current.some(({ spaceId, windowId }) =>
      spaceId === restored.spaceId && windowId !== null));
    const space = items?.find(({ spaceId }) => spaceId === restored.spaceId);
    assert.ok(space?.windowId);
    assert.ok(!beforeRestore.some(({ id }) => id === space.windowId), 'Restore should open a new window');
    assert.equal(space.name, 'Restore this checkout');
    assert.deepEqual([space.control, space.userReason, space.owner], ['USER_CONTROL', 'released', null]);
    // A restored tab has no address until its page starts to load.
    const liveTabs = await waitFor(() => harness.person.tabsInWindow(space.windowId!),
      (tabs) => tabs.every(({ url }) => url), 'Every restored tab should load its page');
    const summaries = new Map(space.tabs.map((tab) => [tab.tabId, tab]));
    assert.deepEqual(liveTabs.map(({ id, url, active }) => {
      const tab = summaries.get(id!);
      return [url, active, tab?.openedBy, tab?.managed];
    }), [[firstUrl, false, 'agent', true], [secondUrl, true, 'agent', true], ['about:blank', false, 'user', false]]);
    assert.ok(!items?.some(({ spaceId }) => spaceId === forgotten.spaceId));
  });
});
