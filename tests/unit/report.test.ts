import assert from 'node:assert/strict';
import { test } from 'node:test';

type Request = {
  requestId: string;
  method: string;
  url: string;
  type: string;
  status: number;
  ms: number;
  requestHeaders?: Record<string, string>;
  responseHeaders?: Record<string, string>;
  postData?: string;
  responseBody?: string;
};
type Capture = { requests?: Request[]; actions?: { op: string; detail: string }[]; screenshot?: string };
type Draft = {
  steps: { title: string; actions: unknown[]; notes: string[]; requests: { requestId: string }[]; keyRequests: unknown[] }[];
};
type ReportBuilder = {
  addStep(step: { title: string; how?: string; expect?: string }, previous?: Capture): void;
  addNote(note: { requestId?: string; note?: string; purpose?: string; fields?: { name: string; expected: string; actual: string }[] }): void;
  update(fields: { attempts?: { reproduced: number; total: number }; hypothesis?: string; actual?: string }): void;
  toMarkdown(current?: Capture): string;
  toJson(current?: Capture): Draft;
};

async function report() {
  const modulePath = '../../mcp/report.ts';
  const { createReport } = await import(modulePath);
  return createReport({
    title: 'Add to cart fails', bugId: 'SHOP-12', environment: 'Test cart',
    preconditions: ['Sign in as a test customer'], expected: 'Add the kettle', actual: 'The buttons stay disabled',
  }, {
    browser: 'Chrome 158', viewport: { width: 1440, height: 900 }, date: '2026-12-20T14:03:00Z',
    startPage: 'http://localhost:8790/product/kettle', agent: 'QA Agent',
  }) as ReportBuilder;
}

function request(requestId: string, url: string, changes: Partial<Request> = {}): Request {
  return { requestId, url: `http://localhost:8790${url}`, type: 'Fetch', method: 'GET', status: 200, ms: 84, ...changes };
}

test('renders the specified report layout with captured facts and attributed claims', async () => {
  const draft = await report();
  draft.addStep({ title: 'Reload the product', how: 'Reload normally.', expect: 'The Add to cart button works.' });
  draft.addNote({ note: 'The cart was empty before reload.' });
  draft.addStep({ title: 'Add the kettle' }, { screenshot: 'step-1.png' });
  draft.update({ attempts: { reproduced: 3, total: 4 }, hypothesis: 'The form key may be stale.', actual: 'The server returns 500' });
  const capture = {
    actions: [{ op: 'click', detail: 'Add to cart' }],
    screenshot: 'step-2.png',
    requests: [request('cart-7', '/api/cart/add', { method: 'POST', status: 500 })],
  };
  const json = draft.toJson(capture);
  assert.equal(json.steps[1]?.requests[0]?.requestId, 'cart-7');
  assert.deepEqual(json.steps[0]?.notes, ['The cart was empty before reload.']);
  const markdown = draft.toMarkdown(capture);
  assert.match(markdown, /^# SHOP-12 · Add to cart fails\n\*\*Reproduced 3\/4\*\* · Test cart · Chrome 158 · 1440×900/);
  assert.deepEqual(markdown.match(/^## .+$/gm), [
    '## Before you start', '## Expected', '## Actual', '## Steps to reproduce', '## Key requests', '## Likely cause (hypothesis)',
  ]);
  assert.match(markdown, /Start page: http:\/\/localhost:8790\/product\/kettle/);
  assert.match(markdown, /### 1\. Reload the product\nReload normally\.\nExpect: The Add to cart button works\.\n!\[After step 1\]\(step-1.png\)/);
  assert.match(markdown, /### 2\. Add the kettle[\s\S]*click[^\n]*Add to cart[\s\S]*POST \/api\/cart\/add[^\n]*500[^\n]*84 ms/i);
  assert.match(markdown, /The server returns 500/);
  assert.match(markdown, /The form key may be stale\.\n_Not verified; seen in 3 of 4 attempts\. For a developer to confirm\._/);
  assert.match(markdown, /Requests, statuses, timings and screenshots were recorded by browser-pact;[^\n]+written by QA Agent/);
});

test('lists causal requests, collapses repeated reads, counts assets and ignores noise', async () => {
  const draft = await report();
  draft.addStep({ title: 'Load the cart' });
  const markdown = draft.toMarkdown({ requests: [
    request('page', '/cart', { type: 'Document' }), request('xhr', '/api/items', { type: 'XHR' }),
    request('poll-1', '/api/poll'), request('poll-2', '/api/poll'),
    request('head-1', '/api/poll', { method: 'HEAD' }), request('head-2', '/api/poll', { method: 'HEAD' }),
    request('write', '/updates', { method: 'POST', type: 'Other' }),
    request('failure', '/missing.css', { type: 'Stylesheet', status: 404 }),
    request('image-1', '/first.png', { type: 'Image' }), request('image-2', '/second.png', { type: 'Image' }),
    request('script', '/shop.js', { type: 'Script' }),
    request('ping', '/analytics', { method: 'POST', type: 'Ping' }),
    request('csp', '/policy-report', { method: 'POST', type: 'CSPViolationReport' }),
    request('preflight', '/preflight', { method: 'OPTIONS', type: 'Preflight' }),
  ] });
  assert.match(markdown, /GET \/cart/);
  assert.match(markdown, /GET \/api\/items/);
  assert.match(markdown, /GET \/api\/poll[^\n]*×2/);
  assert.match(markdown, /HEAD \/api\/poll[^\n]*×2/);
  assert.equal(markdown.match(/\/api\/poll/g)?.length, 2);
  assert.match(markdown, /POST \/updates/);
  assert.match(markdown, /\/missing\.css[^\n]*404/);
  assert.match(markdown, /\+ 2 images, 1 script/);
  assert.doesNotMatch(markdown, /first\.png|second\.png|shop\.js|analytics|policy-report|preflight/);
});

test('builds key requests only by id and masks credentials in Markdown, JSON and replay', async () => {
  const draft = await report();
  const comparedValue = 'Zq27N7Qf8fJ2tUj0NvD6RpBa9L4HkP3wS1mX5cYv';
  const bodyTail = 'beyond-the-body-limit';
  draft.addStep({ title: 'Submit checkout' });
  draft.addStep({ title: 'Check the result' }, { requests: [
    request('shipping-8', '/api/shipping?token=url-secret-value', {
      method: 'POST', status: 500,
      requestHeaders: { 'content-type': 'application/json', accept: 'application/json', 'x-client': 'test-cart',
        authorization: 'Bearer header-secret-value', cookie: 'session=cookie-secret-value', 'user-agent': 'test-only-agent' },
      responseHeaders: { 'set-cookie': 'sid=response-cookie-value; HttpOnly' },
      postData: JSON.stringify({ token: 'request-body-secret', zip: '01234', data: 'x'.repeat(3000) + bodyTail }),
      responseBody: JSON.stringify({ token: 'response-body-secret', error: 'Shipping failed', data: 'x'.repeat(3000) + bodyTail }),
    }),
  ] });
  assert.throws(() => draft.addNote({ requestId: 'unknown', purpose: 'Fabricated request' }), { code: 'BAD_REQUEST' });
  draft.addNote({ requestId: 'shipping-8', purpose: 'Calculates shipping',
    fields: [{ name: 'tracking', expected: 'quote', actual: comparedValue }] });
  const markdown = draft.toMarkdown();
  const json = JSON.stringify(draft.toJson());
  for (const output of [markdown, json]) {
    assert.doesNotMatch(output, /url-secret-value|header-secret-value|cookie-secret-value|response-cookie-value|request-body-secret|response-body-secret|beyond-the-body-limit/);
    assert.ok(!output.includes(comparedValue));
    assert.match(output, /redacted/i);
    assert.match(output, /Calculates shipping/);
  }
  assert.match(markdown, /POST \/api\/shipping[^\n]*500/);
  assert.match(markdown, /\| tracking \| quote \|/);
  assert.match(markdown, /Shipping failed/);
  assert.match(markdown, /Replay \(add your own session cookies\)/i);
  const curl = markdown.match(/\bcurl\b[\s\S]*?(?=\n```)/)?.[0];
  assert.ok(curl);
  assert.match(curl, /POST[\s\S]*\/api\/shipping/);
  assert.match(curl, /content-type[\s\S]*application\/json/i);
  assert.match(curl, /x-client/i);
  assert.match(curl, /01234/);
  assert.doesNotMatch(curl, /authorization|set-cookie|user-agent/i);
});

test('caps reports at 60 steps, 200 actions and five key requests per step', async () => {
  const draft = await report();
  draft.addStep({ title: 'First' });
  draft.addStep({ title: 'Second' }, {
    actions: Array.from({ length: 201 }, (_, index) => ({ op: 'click', detail: `Item ${index + 1}` })),
    requests: Array.from({ length: 6 }, (_, index) => request(String(index), `/api/item/${index}`)),
  });
  for (let index = 0; index < 5; index++) draft.addNote({ requestId: String(index), purpose: 'Item detail' });
  assert.throws(() => draft.addNote({ requestId: '5', purpose: 'Too many key requests' }), { code: 'BAD_REQUEST' });
  for (let index = 3; index <= 60; index++) draft.addStep({ title: `Step ${index}` });
  assert.throws(() => draft.addStep({ title: 'Step 61' }), { code: 'BAD_REQUEST' });
  const json = draft.toJson();
  assert.equal(json.steps.length, 60);
  assert.equal(json.steps[0]?.actions.length, 200);
  assert.equal(json.steps[0]?.keyRequests.length, 5);
});

test('uses the masked multipart preview in key requests and replay', async () => {
  const draft = await report();
  draft.addStep({ title: 'Upload' });
  const postData = [
    '--form', 'Content-Disposition: form-data; name="token"', '', 'upload-secret',
    '--form', 'Content-Disposition: form-data; name="label"', '', 'invoice', '--form--', '',
  ].join('\r\n');
  draft.addStep({ title: 'Finish' }, { requests: [
    request('valid', '/upload', {
      method: 'POST', requestHeaders: { 'Content-Type': 'multipart/form-data; boundary=form' }, postData,
    }),
    request('invalid', '/incomplete', {
      method: 'POST', requestHeaders: { 'Content-Type': 'multipart/form-data; boundary=form' }, postData: postData.slice(0, -9),
    }),
  ] });
  draft.addNote({ requestId: 'valid' });
  draft.addNote({ requestId: 'invalid' });
  const markdown = draft.toMarkdown();
  assert.doesNotMatch(markdown + JSON.stringify(draft.toJson()), /upload-secret/);
  assert.match(markdown, /--data-raw '[\s\S]*\[redacted 13 chars\][\s\S]*invoice/);
  assert.doesNotMatch(markdown.split('### `POST /incomplete`')[1], /--data-raw/);
});
