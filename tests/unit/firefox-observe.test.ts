import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFirefoxObserver } from '../../broker/firefox-observe.ts';

function fixture() {
  const commands: { method: string; params: any }[] = [];
  const delivered: { agentKey: string; event: any }[] = [];
  let next = 0;
  const failing = new Set<string>();
  const notified: unknown[] = [];
  const observer = createFirefoxObserver({
    command: async <Result>(method: string, params: any) => {
      commands.push({ method, params });
      if (failing.has(method)) throw new Error(`${method} failed`);
      next += 1;
      return ({
        'browsingContext.getTree': { contexts: [{ context: params.root, children: [{ context: `${params.root}-frame`, children: [] }] }] },
        'session.subscribe': { subscription: `subscription-${next}` },
        'network.addDataCollector': { collector: `collector-${next}` },
        'network.addIntercept': { intercept: `intercept-${next}` },
        'network.getData': { bytes: { type: 'string', value: 'the body' } },
      }[method] ?? {}) as Result;
    },
    deliver: (agentKey, event) => delivered.push({ agentKey, event }),
    notify: (message) => notified.push(message),
  });
  const sent = (method: string) => commands.filter((command) => command.method === method).map((command) => command.params);
  const request = (context: string, id: string, url: string, isBlocked = false) => observer.event('network.beforeRequestSent', {
    context, isBlocked, redirectCount: 0, navigation: null,
    request: { request: id, url, method: 'GET', bodySize: 0, headers: [], destination: '', initiatorType: 'fetch' },
  });
  const settled = () => new Promise((resolve) => setTimeout(resolve, 10));
  return { observer, commands, delivered, notified, failing, sent, request, settled };
}

test('only the events of a watched tab and its frames reach its Agent', async () => {
  const { observer, delivered, request, settled } = fixture();
  observer.watch({ context: 'tab', tabId: 4, agentKey: 'agent' });
  await observer.ready('tab');
  request('tab', 'one', 'https://page.test/');
  request('tab-frame', 'two', 'https://frame.test/');
  request('person', 'three', 'https://private.test/');
  observer.event('log.entryAdded', { type: 'console', method: 'log', level: 'info', text: 'private', source: { context: 'person' }, timestamp: Date.now() });
  await settled();
  assert.deepEqual(delivered.map(({ agentKey, event }) => [agentKey, event.tabId, event.params.id]),
    [['agent', 4, 'one'], ['agent', 4, 'two']]);
});

test('a lift continues paused requests, one that arrives meanwhile too, and undoes what it set', async () => {
  const { observer, sent, request, settled } = fixture();
  observer.watch({ context: 'tab', tabId: 4, agentKey: 'agent' });
  await observer.settings('tab', { emulation: { width: 500, height: 400, offline: true }, rules: [{ id: 'rule-1', urlPattern: '*', block: true }] });
  assert.equal(sent('network.addIntercept').length, 1);
  observer.lift('tab');
  request('tab', 'late', 'https://page.test/late', true);
  await settled();
  assert.deepEqual(sent('network.failRequest'), []);
  assert.deepEqual(sent('network.continueRequest'), [{ request: 'late' }]);
  assert.equal(sent('network.removeIntercept').length, 1);
  assert.deepEqual(sent('browsingContext.setViewport').at(-1), { context: 'tab', viewport: null, devicePixelRatio: null });
  assert.deepEqual(sent('emulation.setNetworkConditions').at(-1), { contexts: ['tab'], networkConditions: null });
  assert.equal(sent('session.unsubscribe').length, 1);
  assert.equal(sent('network.removeDataCollector').length, 1);
});

test('the lifts of an Agent that left and of a lost extension reach each of its tabs', async () => {
  const { observer, sent, settled } = fixture();
  observer.watch({ context: 'first', tabId: 1, agentKey: 'one' });
  observer.watch({ context: 'second', tabId: 2, agentKey: 'two' });
  observer.liftAgent('one');
  await settled();
  assert.equal(sent('session.unsubscribe').length, 1);
  observer.liftAll();
  await settled();
  assert.equal(sent('session.unsubscribe').length, 2);
});

test('a body is read only of a request that the tab made', async () => {
  const { observer, request, settled } = fixture();
  observer.watch({ context: 'first', tabId: 1, agentKey: 'one' });
  observer.watch({ context: 'second', tabId: 2, agentKey: 'two' });
  await observer.ready('second');
  request('second', 'theirs', 'https://page.test/');
  await settled();
  await assert.rejects(observer.body('first', 'theirs', 'response'), { code: 'BAD_REQUEST' });
  assert.deepEqual(await observer.body('second', 'theirs', 'response'), { body: 'the body', base64Encoded: false });
  observer.lift('second');
  await assert.rejects(observer.body('second', 'theirs', 'response'), { code: 'BAD_REQUEST' });
});

test('a paused request is let go or failed also when its rules cannot be read or carried out', async () => {
  const { observer, sent, request, settled } = fixture();
  observer.watch({ context: 'tab', tabId: 4, agentKey: 'agent' });
  await observer.settings('tab', { emulation: null, rules: [{ id: 'rule-1', urlPattern: 5 as unknown as string }] });
  request('tab', 'one', 'https://page.test/', true);
  await settled();
  assert.deepEqual(sent('network.failRequest'), [{ request: 'one' }]);
});

test('nothing from before the current watch is delivered, on a first watch or after a lift', async () => {
  const { observer, delivered, request, settled } = fixture();
  const log = (text: string, timestamp: number) => observer.event('log.entryAdded',
    { source: { context: 'tab' }, type: 'console', method: 'log', level: 'info', text, timestamp });
  const texts = () => delivered.filter(({ event }) => event.method === 'console').map(({ event }) => event.params.text);
  const early = Date.now() - 1;
  observer.watch({ context: 'tab', tabId: 4, agentKey: 'agent' });
  await observer.ready('tab');
  log('before the first watch', early);
  observer.lift('tab');
  await settled();
  const between = Date.now();
  await settled();
  observer.watch({ context: 'tab', tabId: 4, agentKey: 'agent' });
  await observer.ready('tab');
  log('of the Person’s time', between);
  log('of this watch', Date.now() + 1);
  // What a request of before the watch still does is of that time too.
  observer.event('network.responseStarted', { context: 'tab', request: { request: 'old', url: 'https://page.test/', headers: [] },
    response: { status: 200, statusText: 'OK', mimeType: 'text/plain', headers: [] } });
  observer.event('network.responseCompleted', { context: 'tab', request: { request: 'old', url: 'https://page.test/', headers: [], bodySize: 1 } });
  await settled();
  assert.deepEqual(texts(), ['of this watch']);
  assert.deepEqual(delivered.filter(({ event }) => !['console', 'lifted'].includes(event.method)), []);
});

test('no request is paused unless its event can be heard, and a later change tries again', async () => {
  const { observer, sent, failing, settled } = fixture();
  failing.add('session.subscribe');
  observer.watch({ context: 'tab', tabId: 4, agentKey: 'agent' });
  await settled();
  const rules = [{ id: 'rule-1', urlPattern: '*' }];
  await assert.rejects(observer.settings('tab', { emulation: null, rules }), /session.subscribe failed/);
  assert.equal(sent('network.addIntercept').length, 0);
  failing.clear();
  await observer.settings('tab', { emulation: null, rules });
  assert.equal(sent('network.addIntercept').length, 1);
});

test('while an intercept cannot be removed, what it pauses is still let go', async () => {
  const { observer, sent, failing, request, settled } = fixture();
  observer.watch({ context: 'tab', tabId: 4, agentKey: 'agent' });
  await observer.settings('tab', { emulation: null, rules: [{ id: 'rule-1', urlPattern: '*', block: true }] });
  failing.add('network.removeIntercept');
  observer.lift('tab');
  await settled();
  assert.equal(sent('network.removeIntercept').length, 2, 'the removal is tried again');
  assert.equal(sent('session.unsubscribe').length, 0);
  request('tab', 'later', 'https://page.test/', true);
  await settled();
  assert.deepEqual(sent('network.continueRequest'), [{ request: 'later' }]);
});

function popupDownload(observer: ReturnType<typeof fixture>['observer'], download: string) {
  observer.event('browsingContext.downloadWillBegin',
    { context: 'popup', download, url: 'https://page.test/file', suggestedFilename: 'file.txt' });
}

test('a popup counts for its opener only until it has loaded a page', async () => {
  const { observer, notified, settled } = fixture();
  observer.watch({ context: 'tab', tabId: 4, agentKey: 'agent' });
  await observer.ready('tab');
  observer.event('browsingContext.contextCreated', { context: 'popup', originalOpener: 'tab' });
  observer.event('browsingContext.load', { context: 'popup', url: 'about:blank' });
  popupDownload(observer, 'opening');
  // From then on it can be anywhere, also in a window of the Person.
  observer.event('browsingContext.load', { context: 'popup', url: 'https://page.test/popup' });
  popupDownload(observer, 'later');
  await settled();
  assert.deepEqual(notified.map((message) => (message as { download?: string }).download), ['opening']);
});

test('a button that a dialog keeps down is let go again when the dialog closes', async () => {
  const { observer, sent, settled } = fixture();
  observer.event('browsingContext.userPromptOpened', { context: 'tab', type: 'alert', message: 'Hi' });
  await observer.release('tab');
  observer.event('browsingContext.userPromptClosed', { context: 'tab' });
  await settled();
  assert.deepEqual(sent('input.releaseActions'), [{ context: 'tab' }]);
});

test('a lift takes the file chooser trap out of every frame of the tab', async () => {
  const { observer, sent, settled } = fixture();
  observer.watch({ context: 'tab', tabId: 4, agentKey: 'agent' });
  await observer.ready('tab');
  observer.lift('tab');
  await settled();
  const stops = sent('script.callFunction').filter((params) => params.functionDeclaration.includes('browser-pact.chooser'));
  assert.deepEqual(stops.map((params) => params.target), [{ context: 'tab' }, { context: 'tab-frame' }]);
});

test('a request of a frame that is gone ends, also one that Firefox reports only afterwards', async () => {
  const { observer, delivered, request, settled } = fixture();
  observer.watch({ context: 'tab', tabId: 4, agentKey: 'agent' });
  await observer.ready('tab');
  request('tab', 'page', 'https://page.test/');
  request('tab-frame', 'early', 'https://frame.test/never');
  observer.event('browsingContext.contextDestroyed', { context: 'tab-frame', parent: 'tab', children: [] });
  observer.event('browsingContext.contextCreated', { context: 'under', parent: 'tab-frame' });
  request('under', 'late', 'https://frame.test/inner');
  await settled();
  assert.deepEqual(delivered.filter(({ event }) => event.method === 'done').map(({ event }) => event.params),
    [{ id: 'early', failure: 'NS_BINDING_ABORTED' }, { id: 'late', failure: 'NS_BINDING_ABORTED' }]);
});
