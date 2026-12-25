// Hooks: overview-empty, space-card[data-space-id], space-name/address/state/last-line/agent/activity,
// space-preview (img), space-open, space-primary, space-pause, space-hand-back, space-menu,
// filter-all/filter-needs-you/filter-paused[data-count], new-space, saved-spaces,
// space-stop/space-close/space-rename/space-assign, space-name-input, confirm/cancel, agent-option[data-agent-key].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import { createSpace, toolResult, waitFor } from './g1-tools.ts';
import { openPage } from './g2-tools.ts';
import {
  clickAt, extensionWorker, focusedWindow, focusWindow, hook, openOverview, overviewUrl,
  requireOverview, spaces, textAt, windows,
} from './g3-tools.ts';
import { withHarness } from './harness.ts';

const card = (id: number) => `${hook('space-card')}[data-space-id="${id}"]`;
const part = (id: number, name: string) => `${card(id)} ${hook(name)}`;

test('Overview updates ordered cards and live previews in place and filters by control state', async (t) => {
  const load = Math.random() < 0.5 ? [1, 2, 3, 4].map(() => spawn(process.execPath, ['-e', 'for(;;);'])) : [];
  t.after(() => load.forEach((each) => each.kill('SIGKILL')));
  await withHarness({}, async (harness) => {
    const page = await openOverview(harness);
    const w = await extensionWorker(harness);
    await w.evaluate(`{ globalThis.shots = []; const t0 = performance.now();
      const wrap = (owner, name, label, brief) => { const old = owner[name].bind(owner); owner[name] = async (...args) => {
        const l = label(...args); if (!l) return old(...args); const s = performance.now(); const row = [l, Math.round(s - t0), 'open']; shots.push(row);
        try { const r = await old(...args); if (brief) row.push(brief(r)); return r; } catch (e) { row.push(String(e)); throw e; } finally { row[2] = Math.round(performance.now() - s); } }; };
      wrap(chrome.debugger, 'sendCommand', (t, m) => m === 'Page.captureScreenshot' || m === 'Page.getLayoutMetrics' ? t.tabId % 1000 + m.slice(5, 12) : undefined);
      wrap(chrome.debugger, 'attach', (t) => t.tabId % 1000 + 'attach'); wrap(chrome.debugger, 'detach', (t) => t.tabId % 1000 + 'detach');
      wrap(chrome.tabs, 'get', (id) => id % 1000 + 'get', (t) => [t.active, t.url.slice(-20), t.pendingUrl, t.status]);
    }`);
    await page.evaluate(`{ window.seen = []; const t0 = performance.now();
      new MutationObserver((list) => { for (const { target, attributeName } of list) if (target.localName === 'img') seen.push([target.closest('[data-space-id]')?.dataset.spaceId % 1000, attributeName, Math.round(performance.now() - t0), attributeName === 'src' ? target.src.length : target.hidden]); })
        .observe(document, { subtree: true, attributes: true, attributeFilter: ['src', 'hidden'] }); }`);

    await waitFor(() => textAt(page, hook('overview-empty')), (value) => Boolean(value?.trim()), 'Show empty-state prompts');
    const { spaceId: first, page: source } = await openPage(harness, 'First cart',
      `${harness.urls.main}/waits.html?token=private#secret`);
    const { spaceId: second } = await createSpace(harness, 0, 'Needs review', harness.urls.main);
    const { spaceId: third } = await createSpace(harness, 0, 'Other cart', harness.urls.main);
    const { spaceId: fourth } = await createSpace(harness, 0, 'Failed cart', harness.urls.main);
    toolResult(await harness.callTool(0, 'space_status', { spaceId: first, text: 'Checking stock' }));
    toolResult(await harness.callTool(0, 'space_handoff', { spaceId: second, reason: 'Review the order' }));
    toolResult(await harness.callTool(0, 'space_mark_error', { spaceId: fourth, message: 'No stock' }));

    const visibleIds = () => page.evaluate<number[]>(`[...document.querySelectorAll(${JSON.stringify(hook('space-card'))})]
      .filter(element => element.checkVisibility()).map(element => Number(element.dataset.spaceId))`);
    await waitFor(visibleIds, (ids) => ids.length === 4, 'Show four live cards');
    assert.deepEqual(await visibleIds(), [first, second, third, fourth]);
    await waitFor(() => textAt(page, part(first, 'space-last-line')), (value) => value === 'Checking stock', 'Show current status');
    assert.equal(await textAt(page, part(first, 'space-state')), 'Agent driving');
    assert.equal(await textAt(page, part(first, 'space-address')), `${new URL(harness.urls.main).host}/waits.html`);
    assert.ok(await textAt(page, part(first, 'space-agent')));
    assert.ok(await textAt(page, part(first, 'space-activity')));

    const image = JSON.stringify(part(first, 'space-preview'));
    // The middle of the tile, away from the Agent's edge light.
    const tile = await source.evaluate<{ x: number; y: number }>(`(() => {
      const { width, height } = document.querySelector('#tile').getBoundingClientRect();
      return { x: width / 2 / innerWidth, y: height / 2 / innerHeight };
    })()`);
    const previewPixel = () => page.evaluate<number[] | null>(`(() => {
      const image = document.querySelector(${image});
      if (!image?.complete || !image.naturalWidth) return null;
      const canvas = new OffscreenCanvas(1, 1);
      const context = canvas.getContext('2d');
      context.drawImage(image, Math.floor(image.naturalWidth * ${tile.x}), Math.floor(image.naturalHeight * ${tile.y}),
        1, 1, 0, 0, 1, 1);
      return Array.from(context.getImageData(0, 0, 1, 1).data);
    })()`);
    const since = performance.now();
    try { await waitFor(previewPixel, (pixel) => Boolean(pixel && pixel[0] - pixel[1] > 90), 'Show the source red preview tile'); }
    finally { console.log('SHOTS', Math.round(performance.now() - since), load.length, JSON.stringify(await w.evaluate('shots')), JSON.stringify(await page.evaluate(`[document.hidden, seen, document.querySelector(${image})?.outerHTML.slice(0, 90), innerWidth]`))); }
    await page.evaluate(`window.previewBefore = document.querySelector(${image});
      window.cardBefore = document.querySelector(${JSON.stringify(card(first))});
      document.querySelector(${JSON.stringify(part(first, 'space-open'))}).focus();
      window.focusBefore = document.activeElement;`);
    await source.evaluate('document.querySelector("#tile").style.background = "rgb(13, 171, 97)"');
    await waitFor(previewPixel, (pixel) => Boolean(pixel && pixel[1] - pixel[0] > 95), 'Refresh the live preview');
    assert.equal(await page.evaluate(`window.previewBefore === document.querySelector(${image})
      && window.cardBefore === document.querySelector(${JSON.stringify(card(first))})
      && window.focusBefore === document.activeElement`), true);

    await clickAt(page, part(third, 'space-pause'));
    await waitFor(() => textAt(page, part(third, 'space-state')), (value) => value === 'Paused', 'Pause should reach the card');
    const counts = () => page.evaluate<number[]>(`['all', 'needs-you', 'paused'].map(name =>
      Number(document.querySelector('[data-testid="filter-' + name + '"]').dataset.count))`);
    await waitFor(counts, (value) => value.join() === '4,2,1', 'Show the updated filter counts');
    await clickAt(page, hook('filter-needs-you'));
    assert.deepEqual(await visibleIds(), [second, fourth]);
    await clickAt(page, hook('filter-paused'));
    assert.deepEqual(await visibleIds(), [third]);
    await clickAt(page, hook('filter-all'));
    await clickAt(page, part(first, 'space-primary'));
    await waitFor(() => spaces(harness), (items) => items.some(({ spaceId, userReason }) =>
      spaceId === first && userReason === 'takeover'), 'Take over from the Overview');
    await waitFor(counts, (value) => value.join() === '4,2,2', 'Count Take over under Paused');
    await clickAt(page, part(second, 'space-hand-back'));
    await waitFor(() => spaces(harness), (items) => items.some(({ spaceId, control }) =>
      spaceId === second && control === 'AGENT_CONTROL'), 'Hand back from the Overview');
    await clickAt(page, part(third, 'space-primary'));
    await waitFor(() => textAt(page, part(third, 'space-state')), (value) => value === 'Agent driving', 'Resume from the Overview');
  });
});

test.skip('Overview focuses, renames, assigns, creates, stops and confirms closing Spaces', async () => {
  await withHarness({ agents: 2 }, async (harness) => {
    const page = await openOverview(harness);
    const { spaceId, windowId } = await createSpace(harness, 0, 'Order research', harness.urls.main);
    const menu = async (id: number, action: string) => {
      await clickAt(page, part(id, 'space-menu'));
      await clickAt(page, hook(action));
    };
    await waitFor(() => textAt(page, part(spaceId, 'space-name')), (name) => name === 'Order research',
      'Wait for the new Space card');
    await page.evaluate(`document.querySelector(${JSON.stringify(part(spaceId, 'space-open'))}).focus()`);
    await page.keys({ key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await waitFor(() => focusedWindow(harness), (id) => id === windowId, 'Enter should focus the Space window');
    const overviewWindow = (await windows(harness)).find((window) =>
      window.tabs?.some((tab) => tab.url === overviewUrl(harness)));
    assert.ok(overviewWindow?.id);
    await focusWindow(harness, overviewWindow.id);

    await menu(spaceId, 'space-rename');
    await page.evaluate(`document.querySelector(${JSON.stringify(hook('space-name-input'))}).select()`);
    await page.command('Input.insertText', { text: 'Renamed order' });
    await clickAt(page, hook('confirm'));
    await waitFor(() => textAt(page, part(spaceId, 'space-name')), (value) => value === 'Renamed order', 'Show the new name');

    await page.evaluate(`document.querySelector(${JSON.stringify(hook('new-space'))}).click()`);
    assert.equal((await spaces(harness)).length, 1, 'A synthetic click should leave the list alone');
    await clickAt(page, hook('new-space'));
    const readUnclaimed = async () => (await spaces(harness)).filter(({ userReason }) => userReason === 'unclaimed');
    const [unclaimed] = await waitFor(readUnclaimed, (items) => items.length === 1, 'Create an unclaimed Space');
    assert.equal(unclaimed.control, 'USER_CONTROL');
    assert.equal(unclaimed.createdBy, 'user');
    await waitFor(() => focusedWindow(harness), (id) => id === unclaimed.windowId, 'New Space should focus its window');
    await focusWindow(harness, overviewWindow.id);
    await page.keys({ key: 'n', code: 'KeyN', text: 'n', windowsVirtualKeyCode: 78 });
    await waitFor(readUnclaimed, (items) => items.length === 2, 'N should create a second Space');
    await focusWindow(harness, overviewWindow.id);
    assert.ok(await page.evaluate(`Boolean(document.querySelector(${JSON.stringify(hook('saved-spaces'))}))`));

    // An Agent claims a Space while its menu is open. The items must stay where the Person is aiming.
    const other = (await readUnclaimed()).find((space) => space.spaceId !== unclaimed.spaceId);
    assert.ok(other);
    await clickAt(page, part(other.spaceId, 'space-menu'));
    const itemsAt = () => page.evaluate<number[]>(`${JSON.stringify(['space-stop', 'space-close'].map(hook))}
      .map((item) => document.querySelector(item)?.getBoundingClientRect().y ?? 0)`);
    const before = await waitFor(itemsAt, (tops) => tops.every(Boolean), 'The menu should open');
    toolResult(await harness.callTool(1, 'space_claim', { spaceId: other.spaceId }));
    await waitFor(() => textAt(page, part(other.spaceId, 'space-state')), (value) => value === 'Agent driving', 'Show the claim');
    assert.deepEqual(await itemsAt(), before);
    await clickAt(page, part(other.spaceId, 'space-menu'));
    // Opened while an Agent owns the Space, the same menu must offer Assign once the Agent releases it.
    await clickAt(page, part(other.spaceId, 'space-menu'));
    const ownedBefore = await waitFor(itemsAt, (tops) => tops.every(Boolean), 'The menu should open again');
    const canAssign = () => page.evaluate<boolean>(`(() => {
      const assign = document.querySelector(${JSON.stringify(hook('space-assign'))});
      return assign.checkVisibility() && !assign.disabled;
    })()`);
    assert.equal(await canAssign(), false);
    toolResult(await harness.callTool(1, 'space_release', { spaceId: other.spaceId }));
    await waitFor(canAssign, Boolean, 'The open menu should offer Assign after a release');
    assert.deepEqual(await itemsAt(), ownedBefore);
    await clickAt(page, part(other.spaceId, 'space-menu'));

    const { you } = toolResult<{ you: string }>(await harness.callTool(1, 'spaces_list'));
    await menu(unclaimed.spaceId, 'space-assign');
    await clickAt(page, `${hook('agent-option')}[data-agent-key="${you}"]`);
    await waitFor(() => page.evaluate('document.querySelector("dialog").open'), (open) => !open, 'Assign should close the dialog');
    toolResult(await harness.callTool(1, 'space_claim', { spaceId: unclaimed.spaceId }));

    await menu(unclaimed.spaceId, 'space-stop');
    await waitFor(() => textAt(page, part(unclaimed.spaceId, 'space-state')), (value) => value === 'Stopped', 'Stop keeps the Space');
    assert.ok(await harness.person.window(unclaimed.windowId!));

    await menu(spaceId, 'space-close');
    assert.match(await textAt(page, '[role="dialog"], dialog') ?? '', /Stop the task and close this Space\?/);
    await clickAt(page, hook('cancel'));
    assert.ok(await harness.person.window(windowId));
    await menu(spaceId, 'space-close');
    await clickAt(page, hook('confirm'));
    await waitFor(() => windows(harness), (items) => !items.some(({ id }) => id === windowId), 'Confirm should close the Space window');
  });
});

test.skip('the toolbar and Overview shortcut open or reuse an Overview outside Space windows', async () => {
  await withHarness({}, async (harness) => {
    await requireOverview(harness);
    const { spaceId, windowId, tabId } = await createSpace(harness, 0, 'Gated Space', harness.urls.main);
    const worker = await extensionWorker(harness);
    const browserWindows = () => worker.evaluate<chrome.windows.Window[]>('chrome.windows.getAll({ populate: true })');
    const overviewTabs = async () => (await browserWindows()).flatMap((window) => window.tabs ?? [])
      .filter((tab) => tab.url === overviewUrl(harness));
    const ordinary = (await browserWindows()).find((window) => window.type === 'normal' && window.id !== windowId);
    assert.ok(ordinary?.id);
    await focusWindow(harness, ordinary.id);
    await focusWindow(harness, windowId);
    // Send browser UI events at Chrome's extension API boundary in headed and headless runs.
    await worker.evaluate(`chrome.tabs.get(${tabId}).then(tab => chrome.action.onClicked.dispatch(tab))`);
    const [overview] = await waitFor(overviewTabs, (tabs) => tabs.length === 1, 'The toolbar should open Overview');
    assert.equal(overview.windowId, ordinary.id);
    assert.equal((await spaces(harness)).find((space) => space.spaceId === spaceId)?.control, 'AGENT_CONTROL');

    await focusWindow(harness, windowId);
    await worker.evaluate(`chrome.tabs.get(${tabId}).then(tab => chrome.commands.onCommand.dispatch('open-overview', tab))`);
    await waitFor(() => focusedWindow(harness), (id) => id === ordinary.id, 'Shortcut should focus the existing Overview');
    assert.deepEqual((await overviewTabs()).map(({ id }) => id), [overview.id]);

    for (const { id } of await browserWindows()) {
      if (id !== windowId) await worker.evaluate(`chrome.windows.remove(${id})`);
    }
    // Chrome can answer before the windows, and the old Overview in them, are gone.
    await waitFor(browserWindows, (items) => items.every(({ id }) => id === windowId), 'Close every window but the Space');
    await worker.evaluate(`chrome.tabs.get(${tabId}).then(tab => chrome.action.onClicked.dispatch(tab))`);
    const [newOverview] = await waitFor(overviewTabs, (tabs) => tabs.length === 1, 'Create a window when every window is a Space');
    assert.notEqual(newOverview.windowId, windowId);
    assert.equal((await browserWindows()).find(({ id }) => id === newOverview.windowId)?.type, 'normal');
  });
});
