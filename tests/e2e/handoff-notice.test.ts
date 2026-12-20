// Hooks: notify-me is a checkbox or role=switch with aria-checked; filter-needs-you has data-count.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toolResult, waitFor } from './g1-tools.ts';
import { openPage } from './g2-tools.ts';
import { clickAt, extensionWorker, focusedWindow, focusWindow, hook, openOverview, windows } from './g3-tools.ts';
import { withHarness } from './harness.ts';
import { dockOn } from './person.ts';

test('hand-off notices are opt-in, contain only the reason, are sent once and focus their Space', async () => {
  // Replace only the OS notification boundary in the worker before it registers listeners.
  await withHarness({ workerSetup: `
    const listeners = new Set();
    self.notices = [];
    Object.defineProperty(chrome, 'notifications', { configurable: true, value: {
      create: async (id, options) => {
        if (typeof id === 'object') [id, options] = [String(self.notices.length + 1), id];
        self.notices.push({ id, options });
        return id;
      },
      clear: async () => true,
      onClicked: {
        addListener: listener => listeners.add(listener),
        removeListener: listener => listeners.delete(listener),
        dispatch: id => { for (const listener of listeners) listener(id); },
      },
    } });
    chrome.permissions.contains = async () => self.noticePermission === true;
  ` }, async (harness) => {
    const overview = await openOverview(harness);
    const worker = await extensionWorker(harness);
    const { page, spaceId, windowId } = await openPage(harness, 'Private checkout name',
      `${harness.urls.main}/small-viewport.html?token=private-fixture-value`);
    const overviewWindow = (await windows(harness)).find(({ id, tabs }) =>
      id !== windowId && tabs?.some(({ url }) => url?.endsWith('/overview.html')));
    assert.ok(overviewWindow?.id);
    await focusWindow(harness, overviewWindow.id);

    // The permission prompt is a browser surface outside the Overview page.
    const interceptPermission = `(() => {
      globalThis.noticePermission = false;
      globalThis.noticePermissionRequests = [];
      chrome.permissions.contains = async ({ permissions }) =>
        permissions.includes('notifications') && globalThis.noticePermission;
      chrome.permissions.request = async (request) => {
        globalThis.noticePermissionRequests.push(request);
        return globalThis.noticePermission = globalThis.acceptNoticePermission === true;
      };
    })()`;
    await overview.evaluate(interceptPermission);
    // The permission request originates from the trusted Overview click.
    const toggle = hook('notify-me');
    const enabled = () => overview.evaluate<boolean>(`(() => {
      const toggle = document.querySelector(${JSON.stringify(toggle)});
      if (!toggle) throw new Error('Notify me switch is absent');
      return toggle instanceof HTMLInputElement ? toggle.checked : toggle.getAttribute('aria-checked') === 'true';
    })()`);
    const requests = () => overview.evaluate<chrome.permissions.Permissions[]>('globalThis.noticePermissionRequests');
    const notices = () => worker.evaluate<{ id: string; options: chrome.notifications.NotificationOptions }[]>('self.notices');
    const handoff = async (reason: string) => {
      toolResult(await harness.callTool(0, 'space_handoff', { spaceId, reason }));
      await dockOn(page).button('Give back');
      await waitFor(() => overview.evaluate(`document.querySelector(${JSON.stringify(hook('filter-needs-you'))})?.dataset.count`),
        (count) => count === '1', 'The Overview should show the hand-off');
    };
    assert.equal(await enabled(), false);
    assert.deepEqual(await requests(), []);
    await handoff('Review without a notification');
    assert.deepEqual(await notices(), []);
    toolResult(await harness.callTool(0, 'space_resume', { spaceId }));
    await dockOn(page).button('Take over');

    await clickAt(overview, toggle);
    await waitFor(requests, (items) => items.length === 1, 'Enabling notices should request permission');
    assert.deepEqual(await requests(), [{ permissions: ['notifications'] }]);
    await waitFor(enabled, (value) => value === false, 'Declining permission should leave the switch off');

    await overview.evaluate('globalThis.acceptNoticePermission = true');
    await worker.evaluate('self.noticePermission = true');
    await clickAt(overview, toggle);
    await waitFor(enabled, Boolean, 'Granting permission should enable the switch');

    const reason = 'Please review the shipping address';
    await handoff(reason);
    const [notification] = await waitFor(notices, (items) => items.length === 1, 'Send one notice for the hand-off');
    assert.equal(notification.options.message, reason);
    assert.ok(!notification.options.contextMessage);
    assert.doesNotMatch(JSON.stringify(notification.options), /Private checkout|private-fixture-value|Small viewport fixture/);

    // A tab title change causes another push while the same hand-off is waiting.
    await page.evaluate("document.title = 'Updated checkout title'");
    await waitFor(async () => {
      const { spaces } = toolResult<{ spaces: { spaceId: number; tabs: { title?: string }[] }[] }>(
        await harness.callTool(0, 'spaces_list'),
      );
      return spaces.find((space) => space.spaceId === spaceId)?.tabs[0]?.title;
    }, (title) => title === 'Updated checkout title', 'The worker should observe the tab update');
    assert.equal((await notices()).length, 1);
    assert.equal(await focusedWindow(harness), overviewWindow.id);
    await worker.evaluate(`chrome.notifications.onClicked.dispatch(${JSON.stringify(notification.id)})`);
    await waitFor(() => focusedWindow(harness), (id) => id === windowId, 'Clicking the notice should focus its Space');
  });
});
