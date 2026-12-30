import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import * as chromium from '../../extension/src/browser/chrome.ts';
import * as firefox from '../../extension/src/browser/firefox.ts';
import { EXTENSION_ID, FIREFOX_EXTENSION_ID } from '../../shared/identity.ts';

function browserApi(t: TestContext, api: unknown) {
  Object.defineProperty(globalThis, 'chrome', { configurable: true, value: api });
  t.after(() => Reflect.deleteProperty(globalThis, 'chrome'));
}

test('Firefox keeps Space checkpoints in storage.session even when local storage is available', async (t) => {
  let saved: Record<string, unknown> = {};
  const session = {
    get: async () => saved,
    set: async (value: typeof saved) => { saved = structuredClone(value); },
  };
  browserApi(t, { storage: { session, get local() { return assert.fail('Firefox must keep checkpoints out of storage.local'); } } });

  const checkpoint = { epoch: 'run', spaces: [{ ownerProof: 'private', url: 'https://example.test/private' }] };
  await (await firefox.openCheckpointStorage()).set({ spaceCheckpoint: checkpoint });
  const reopened = await firefox.openCheckpointStorage();
  assert.deepEqual(await reopened.get('spaceCheckpoint'), { spaceCheckpoint: checkpoint });
});

test('Firefox says so when it cannot keep Saved Spaces across its restart', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  browserApi(t, { storage: { session: { get: async () => ({}), set: async () => {} } } });
  await firefox.openCheckpointStorage();
  assert.match(String(errors.mock.calls[0]?.arguments[0]), /Saved Spaces are not kept/);
});

test('Firefox refuses checkpoint access when session storage is unavailable', async (t) => {
  browserApi(t, { storage: { get local() { return assert.fail('Firefox must keep checkpoints out of storage.local'); } } });
  await assert.rejects(firefox.openCheckpointStorage(), /checkpoint storage is unavailable in Firefox/i);
});

test('Chrome restricts local storage before making it available for checkpoints', async (t) => {
  let accessLevel: string | undefined;
  const local = {
    async setAccessLevel(options: { accessLevel: string }) { accessLevel = options.accessLevel; },
    async get() {
      assert.equal(accessLevel, 'TRUSTED_CONTEXTS');
      return { spaceCheckpoint: { epoch: 'previous-run' } };
    },
  };
  browserApi(t, { storage: { local } });
  const storage = await chromium.openCheckpointStorage();
  assert.deepEqual(await storage.get('spaceCheckpoint'), { spaceCheckpoint: { epoch: 'previous-run' } });
});

test('Firefox checks the profile origin and add-on ID separately', (t) => {
  const origin = 'moz-extension://af67272d-2d1c-40a1-a1a4-958072668c6e';
  const foreign = 'moz-extension://dbb765cd-5f39-44f3-8c25-95c2a4018b16';
  browserApi(t, { runtime: { id: FIREFOX_EXTENSION_ID, getURL: (path: string) => origin + '/' + path } });

  const sender = { id: FIREFOX_EXTENSION_ID, url: origin + '/overview.html', origin };
  assert.equal(firefox.isOwnExtensionSender(sender), true);
  assert.equal(firefox.isOwnExtensionSender({ ...sender, origin: undefined }), true);
  assert.equal(firefox.isOwnExtensionSender({ ...sender, id: 'elsewhere@example.test' }), false);
  assert.equal(firefox.isOwnExtensionSender({ ...sender, url: foreign + '/overview.html' }), false);
  assert.equal(firefox.isOwnExtensionSender({ ...sender, origin: 'null' }), false);
  assert.equal(firefox.isOwnExtensionSender({ ...sender, url: 'not a URL' }), false);
  assert.equal(firefox.isForeignExtensionFrame(foreign + '/frame.html'), true);
  assert.equal(firefox.isForeignExtensionFrame(origin + '/frame.html'), false);
  assert.equal(firefox.isForeignExtensionFrame('https://example.test/'), false);
});

test('Chrome keeps its extension sender and foreign frame rules', (t) => {
  const origin = 'chrome-extension://' + EXTENSION_ID;
  browserApi(t, { runtime: { id: EXTENSION_ID } });
  assert.equal(chromium.isOwnExtensionSender({ id: EXTENSION_ID, url: origin + '/overview.html', origin }), true);
  assert.equal(chromium.isOwnExtensionSender({ id: EXTENSION_ID, url: origin + '/overview.html', origin: 'null' }), false);
  assert.equal(chromium.isForeignExtensionFrame(origin + '/frame.html'), false);
  assert.equal(chromium.isForeignExtensionFrame('chrome-extension://abcdefghijklmnopabcdefghijklmnop/frame.html'), true);
});

test('Firefox uses the element accessor for a closed shadow root', () => {
  const root = {} as ShadowRoot;
  const element = { openOrClosedShadowRoot: root } as unknown as HTMLElement;
  assert.equal(firefox.openOrClosedShadowRoot(element), root);
  assert.equal(firefox.openOrClosedShadowRoot({} as HTMLElement), null);
});

test('Firefox leaves pending tab and final download URLs unavailable', () => {
  const tab = { pendingUrl: 'https://example.test/loading' };
  const download = { finalUrl: 'https://example.test/redirected' };
  assert.equal(chromium.pendingTabUrl(tab), tab.pendingUrl);
  assert.equal(chromium.finalDownloadUrl(download), download.finalUrl);
  assert.equal(firefox.pendingTabUrl(tab), undefined);
  assert.equal(firefox.finalDownloadUrl(download), undefined);
});

test('Firefox refuses debugger access, screenshot previews and opening a panel for a tab', async () => {
  assert.throws(() => firefox.debuggerApi(), /debugger is unavailable in Firefox/i);
  assert.throws(() => firefox.createPreviewCanvas(320, 200), /previews are unavailable in Firefox/i);
  await assert.rejects(firefox.openPanel(3), /Space panel is unavailable in Firefox/i);
});

test('a new Firefox tab has not committed its first page while it still says about:blank', () => {
  const url = 'https://page.test/';
  // Firefox has no pendingUrl: a tab reports about:blank while its page loads.
  assert.equal(firefox.firstPageCommitted({ url: 'about:blank', status: 'loading' }, url), false);
  // Loading ended with no page: an empty reply, or a download.
  assert.equal(firefox.firstPageCommitted({ url: 'about:blank', status: 'complete' }, url), true);
  assert.equal(firefox.firstPageCommitted({ url }, url), true);
  assert.equal(firefox.firstPageCommitted({ url: 'https://elsewhere.test/' }, url), true);
  assert.equal(firefox.firstPageCommitted({ url: 'about:blank' }, 'about:blank'), true);
  assert.equal(chromium.firstPageCommitted({ url: '', pendingUrl: url }, url), false);
  assert.equal(chromium.firstPageCommitted({ url }, url), true);
});

test('Firefox knows a Space window of this browser run by the mark on it, which a restarted Firefox does not have', async (t) => {
  const marks = new Map<string, unknown>();
  browserApi(t, { sessions: {
    async setWindowValue(windowId: number, key: string, value: unknown) { marks.set(`${windowId} ${key}`, value); },
    async getWindowValue(windowId: number, key: string) { return marks.get(`${windowId} ${key}`); },
  } });
  await firefox.markRunWindow(7, 'first-run');
  assert.equal(await firefox.isRunWindow(7, 'first-run'), true);
  // A restarted Firefox numbers its windows from the start again.
  assert.equal(await firefox.isRunWindow(8, 'first-run'), false);
  assert.equal(await firefox.isRunWindow(7, 'another-run'), false);
});

test('Chrome tells a browser restart by itself and marks no window', async () => {
  await chromium.markRunWindow(7, 'run');
  assert.equal(await chromium.isRunWindow(7, 'run'), true);
});
