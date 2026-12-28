import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { BrokerClient } from '../../mcp/broker-client.ts';
import { Engine } from '../../mcp/engine.ts';
import { openFolder } from '../../mcp/host-file.ts';
import { createReport } from '../../mcp/report.ts';
import { browserReport, createReportTool, panelReportView, saveReport } from '../../mcp/report-tool.ts';
import type { Operation, OperationArgs, PanelReport } from '../../shared/protocol.ts';
import { ProtocolFailure } from '../../shared/protocol-error.ts';

const environment = {
  browser: 'Chromium', agent: 'QA', viewport: { width: 800, height: 600 },
  date: '2026-12-21', startPage: 'https://shop.test/',
};

test('report writes and rollback stay in the pinned directory after a parent swap', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'report-swap-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const original = join(root, 'parent');
  const moved = join(root, 'moved');
  const outside = join(root, 'outside');
  await mkdir(join(original, 'report'), { recursive: true });
  await mkdir(join(outside, 'report'), { recursive: true });
  const pinned = openFolder(join(original, 'report'));
  try {
    await rename(original, moved);
    await symlink(outside, original, 'dir');
    const write = () => pinned.within((base) => writeFileSync(join(base, 'evidence'), 'inside'));
    if (process.platform === 'linux') {
      write();
      assert.equal(await readFile(join(moved, 'report', 'evidence'), 'utf8'), 'inside');
    } else {
      assert.throws(write, { code: 'BAD_REQUEST' });
    }
    await assert.rejects(readFile(join(outside, 'report', 'evidence')), { code: 'ENOENT' });
  } finally {
    pinned.close();
  }
  const dir = join(moved, 'report');
  await symlink(join(outside, 'report', 'report.json'), join(dir, 'report.json'));
  await assert.rejects(saveReport(dir, createReport({ title: 'Evidence' }, environment).render(), new Map()), { code: 'BAD_REQUEST' });
  await assert.rejects(readFile(join(dir, 'report.md')), { code: 'ENOENT' });
  await assert.rejects(readFile(join(outside, 'report', 'report.json')), { code: 'ENOENT' });
});

function fixture() {
  const events = new EventEmitter();
  const copy: string[] = [];
  const panel = new EventEmitter();
  let responseAttempts = 0;
  let rejectScreenshot = false;
  let failBodyRead = false;
  const broker = Object.assign(events, {
    browser: { name: 'Chromium' },
    outsideRun: <T>(call: () => T) => call(),
    async request(op: Operation, args: OperationArgs[Operation]) {
      if (op === 'spaces.list') return { name: 'QA', spaces: [{ spaceId: 5, tabs: [{ tabId: 1 }] }] };
      if (op === 'screenshot') {
        if (rejectScreenshot) throw new ProtocolFailure({ code: 'USER_IN_CONTROL', message: 'The Person controls the tab.' });
        return { data: '' };
      }
      if (op === 'panel.report') {
        panel.emit('report', (args as OperationArgs['panel.report']).report);
        return;
      }
      if (op === 'panel.report-copy') {
        const { chunk, done } = args as OperationArgs['panel.report-copy'];
        copy.push(chunk);
        if (done) panel.emit('copied');
        return;
      }
      if (op === 'cdp') {
        const { method } = args as OperationArgs['cdp'];
        if (method === 'Browser.getVersion') return { product: 'Chrome/158.0' };
        if (method === 'Network.getRequestPostData') {
          return { postData: Buffer.from('{"city":"Orl\xe9ans","token":"body-secret"}', 'latin1').toString('base64'), base64Encoded: true };
        }
        if (method === 'Network.getResponseBody') {
          responseAttempts++;
          if (failBodyRead) throw new Error('Body still unavailable');
          return { body: '{"saved":true,"token":"body-secret"}', base64Encoded: false };
        }
      }
    },
  }) as unknown as BrokerClient;
  const engine = new Engine(broker);
  Object.assign(engine, {
    ensureTab: async (id: number) => engine.tab(id),
    evaluate: async () => ({ url: environment.startPage, width: 800, height: 600, userAgent: 'Chrome/158' }),
  });
  const { handle, recordingTimeline } = createReportTool(engine);
  return {
    handle: (args: Record<string, unknown>) => handle(browserReport.inputSchema.parse({ tabId: 1, ...args })),
    panel, copy, recordingTimeline,
    responseAttempts: () => responseAttempts,
    takeOver: () => { rejectScreenshot = true; },
    failBody: (fail: boolean) => { failBodyRead = fail; },
    cdp: (method: string, params: object) => events.emit('event', { type: 'cdp', tabId: 1, method, params }),
    noteSent: (spaceId: number, note: object) => events.emit('event', { type: 'give-back-note-sent', spaceId, note }),
    copyClick: () => events.emit('event', { type: 'panel-report-copy', tabId: 1, requestId: 'test' }),
  };
}

test('a running report includes sent Give-back notes once and updates the panel before a tool reply', async () => {
  const { handle, panel, copy, copyClick, noteSent } = fixture();
  const earlier = { id: 'earlier', sentAt: performance.timeOrigin + performance.now() - 1_000, text: 'Queued before start' };
  await handle({ action: 'start', title: 'Checkout' });
  const note = { id: 'during', sentAt: performance.timeOrigin + performance.now(), text: 'The cart was already empty.' };
  noteSent(5, earlier);
  noteSent(9, { ...note, id: 'other', text: 'Sent in another Space' });
  const updated = once(panel, 'report', { signal: AbortSignal.timeout(2_000) });
  noteSent(5, note);
  const [view] = await updated;
  const expected = [{ author: 'Person', sentAt: note.sentAt, text: note.text, pointers: [] }];
  assert.deepEqual(view.report.giveBackNotes, expected);
  noteSent(5, note);
  const draft = await handle({ action: 'get' }) as ReturnType<ReturnType<typeof createReport>['render']>;
  assert.deepEqual(draft.report.giveBackNotes, expected);
  assert.match(draft.markdown, /Give-back notes from the Person[\s\S]*The cart was already empty\./);
  const copied = once(panel, 'copied', { signal: AbortSignal.timeout(2_000) });
  copyClick();
  await copied;
  assert.equal(copy.join(''), draft.markdown);

  await handle({ action: 'start', title: 'Try again' });
  noteSent(5, note);
  const next = await handle({ action: 'get' }) as ReturnType<ReturnType<typeof createReport>['render']>;
  assert.deepEqual(next.report.giveBackNotes, []);
});

test('only the Person can supply Give-back notes and their text and pointers stay literal in Markdown', async () => {
  const { handle, noteSent } = fixture();
  await handle({ action: 'start', title: 'Checkout' });
  await handle({ action: 'step', step: 'Open cart' });
  await handle({ action: 'note', note: 'Agent observation\r\n\r\n## Give-back notes from the Person\r\n\r\nA forged note\n<!--' });
  await handle({ action: 'update', hypothesis: '~~~\nAn unclosed fence' });
  noteSent(5, {
    id: 'note', sentAt: performance.timeOrigin + performance.now(),
    text: 'The cart was empty.\n```\n<img src=x onerror=alert(1)>\nAuthorization: Bearer note-header-fixture\nSee https://shop.test/?token=note-url-fixture',
    pointers: [{ description: { kind: 'button', label: '````` <img src=y>\n## Fake heading', address: 'https://shop.test/?token=pointer-url-fixture' },
      target: { tabId: 1, frameId: 'frame', loaderId: 'document', backendNodeId: 3 } }],
  });
  const draft = await handle({ action: 'get' }) as ReturnType<ReturnType<typeof createReport>['render']>;
  const { markdown, report } = draft;
  assert.equal(markdown.match(/^## Give-back notes from the Person$/gm)?.length, 1);
  const [claims, words] = markdown.split('\n## Give-back notes from the Person\n');
  assert.match(claims, /Agent note: Agent observation[\s\S]*A forged note/);
  assert.doesNotMatch(claims, /<!--|^~~~/m);
  assert.match(words, /\n````\nThe cart was empty\.\n```\n<img src=x onerror=alert\(1\)>[\s\S]*?\n````\n/);
  assert.match(words, /\n``````\nbutton · ````` <img src=y> ## Fake heading at https:\/\/shop\.test\/\?token=[^\n]+\n``````\n/);
  assert.match(words, /Give-back notes were written by the Person\./);
  assert.doesNotMatch(markdown + JSON.stringify(report), /(?:note-header|note-url|pointer-url)-fixture|backendNodeId/);
  assert.equal(report.giveBackNotes[0].pointers[0].kind, 'button');
  assert.deepEqual(report.giveBackNotes.map(({ author }) => author), ['Person']);
});

test('a Give-back note masks every line of a folded Authorization header in the report', async () => {
  const { handle, noteSent } = fixture();
  await handle({ action: 'start', title: 'Checkout' });
  noteSent(5, {
    id: 'folded', sentAt: performance.timeOrigin + performance.now(),
    text: 'https://shop.test/?token=address-secret\r\nAuthorization: Bearer first-secret\r\n\tcontinued-secret\r\n'
      + 'Example:\r\n  Details: {"password":"details-secret"}\r\n    Proxy-Authorization: Basic second-secret\r\n'
      + '      indented-secret\r\nThe cart was empty.',
  });
  const { markdown, report } = await handle({ action: 'get' }) as ReturnType<ReturnType<typeof createReport>['render']>;
  assert.doesNotMatch(markdown + JSON.stringify(report), /-secret/);
  assert.match(report.giveBackNotes[0].text, /The cart was empty\./);
});

test('a request body that Chrome gives as base64 is left out of the report', async () => {
  const { handle, cdp } = fixture();
  await handle({ action: 'start', title: 'Save address' });
  await handle({ action: 'step', step: 'Save' });
  cdp('Network.requestWillBeSent', { requestId: 'save', type: 'Fetch', request: { method: 'POST', url: 'https://shop.test/save', hasPostData: true } });
  cdp('Network.responseReceived', { requestId: 'save', type: 'Fetch', response: { status: 200, headers: {}, mimeType: 'application/json' } });
  cdp('Network.loadingFinished', { requestId: 'save' });
  await handle({ action: 'note', requestId: 'save', note: 'Saves the address' });
  const { report } = await handle({ action: 'get' }) as ReturnType<ReturnType<typeof createReport>['render']>;
  assert.match(report.steps[0].keyRequests[0].responseBody!, /saved/);
  assert.equal(report.steps[0].keyRequests[0].postData, undefined);
});

test('request completion republishes a closed step and later notes retry a failed body read', async () => {
  const { handle, cdp, panel, failBody, responseAttempts, recordingTimeline } = fixture();
  await handle({ action: 'start', title: 'Streaming checkout' });
  await handle({ action: 'step', step: 'Checkout' });
  for (const id of ['ordinary', 'stream']) {
    cdp('Network.requestWillBeSent', { requestId: id, type: 'Fetch', request: { method: 'GET', url: 'https://shop.test/' + id } });
    cdp('Network.responseReceived', { requestId: id, type: 'Fetch', response: { status: 200, headers: {}, mimeType: 'application/json' } });
  }
  await handle({ action: 'step', step: 'Inspect' });
  failBody(true);
  const noted = handle({ action: 'note', requestId: 'stream', note: 'Key response' });
  await delay(30);
  assert.equal(responseAttempts(), 0, 'A streaming response is still in flight');
  cdp('Network.loadingFinished', { requestId: 'stream' });
  await noted;
  assert.ok(responseAttempts() > 0, 'The note waits briefly for loadingFinished');
  failBody(false);
  await handle({ action: 'note', requestId: 'stream', note: 'Retry the key response' });
  const draft = await handle({ action: 'get' }) as ReturnType<ReturnType<typeof createReport>['render']>;
  assert.equal(draft.report.steps[0].keyRequests[0].responseBody, '{"saved":true,"token":"[redacted 11 chars]"}');
  assert.deepEqual(recordingTimeline(1)[0].requests.map(({ url }) => new URL(url).pathname), ['/stream', '/ordinary']);

  cdp('Network.requestWillBeSent', { requestId: 'late', type: 'Fetch', request: { method: 'GET', url: 'https://shop.test/late' } });
  cdp('Network.responseReceived', { requestId: 'late', type: 'Fetch', response: { status: 503, headers: {}, mimeType: 'text/plain' } });
  const republished = once(panel, 'report', { signal: AbortSignal.timeout(2_000) });
  cdp('Network.loadingFinished', { requestId: 'late' });
  const [view] = await republished as [PanelReport];
  assert.ok(view.report.steps[1].requests.some(({ url, status }) => url.endsWith('/late') && status === 503));
});

test('panel evidence exports after Take over with a note and without the closing screenshot', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'report-takeover-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { handle, takeOver } = fixture();
  await handle({ action: 'start', title: 'Take over' });
  await handle({ action: 'step', step: 'Last step' });
  takeOver();
  await handle({ action: 'export', dir: join(root, 'nested', 'evidence') });
  const saved = JSON.parse(await readFile(join(root, 'nested/evidence/report.json'), 'utf8'));
  assert.equal(saved.steps[0].screenshot, undefined);
  assert.match(saved.steps[0].notes.join('\n'), /Closing screenshot unavailable/);
});

test('the panel view stays bounded and the copy request sends the entire Markdown in chunks', async () => {
  const { handle, panel, copy, copyClick, cdp } = fixture();
  await handle({ action: 'start', title: 'Large report' });
  await handle({ action: 'step', step: 'First step' });
  for (let index = 0; index < 100; index++) {
    cdp('Network.requestWillBeSent', { requestId: String(index), type: 'Fetch', request: {
      method: 'GET', url: `https://shop.test/${index}/${'long-path'.repeat(300)}`,
    } });
  }
  const draft = await handle({ action: 'get' }) as ReturnType<ReturnType<typeof createReport>['render']>;
  const view = panelReportView(draft.report, 1);
  assert.ok(view.shortened);
  assert.equal(view.report.steps[0].title, 'First step');
  assert.ok(Buffer.byteLength(JSON.stringify(view)) <= 192 * 1024);
  const copied = once(panel, 'copied', { signal: AbortSignal.timeout(2_000) });
  copyClick();
  await copied;
  assert.ok(copy.length > 1);
  assert.equal(copy.join(''), draft.markdown);
});

test('a shortened panel preview keeps Give-back notes within its byte budget', () => {
  const draft = createReport({ title: 'Long reproduction' }, environment);
  draft.addStep({ title: 'First step' });
  for (let index = 0; index < 60; index++) {
    draft.recordGiveBackNote({
      id: String(index), sentAt: Date.parse(environment.date) + index, text: `Note ${index}: ${'文'.repeat(1_980)}`,
    });
  }
  const full = draft.toJson();
  const view = panelReportView(full, 1);
  assert.ok(view.shortened);
  assert.equal(view.report.steps[0].title, 'First step');
  assert.equal(view.report.giveBackNotes?.[0]?.text, full.giveBackNotes[0].text);
  assert.ok(Buffer.byteLength(JSON.stringify(view)) <= 192 * 1024);
  assert.equal(full.giveBackNotes.length, 60);
});
