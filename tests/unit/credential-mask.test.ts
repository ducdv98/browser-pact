import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isTextMime } from '../../extension/src/background/panel-capture.ts';
import { maskBody, maskCredentials } from '../../shared/credential-mask.ts';

test('masks serialized JSON and form fields returned by raw CDP', () => {
  const body = JSON.stringify({ account: { password: 'secret', author: 'Jo' }, items: [{ apiKey: 'abc' }], max_tokens: 10 });
  const postData = 'user%5Bpass%5D=first&user%5Bpass%5D=second&session_state=active&name=Alice';
  const output = maskCredentials({ body, postData }) as { body: string; postData: string };
  assert.deepEqual(JSON.parse(output.body), {
    account: { password: '[redacted 6 chars]', author: 'Jo' },
    items: [{ apiKey: '[redacted 3 chars]' }], max_tokens: 10,
  });
  assert.deepEqual(new URLSearchParams(output.postData).getAll('user[pass]'), ['[redacted 5 chars]', '[redacted 6 chars]']);
  assert.equal(new URLSearchParams(output.postData).get('session_state'), 'active');
  assert.equal(new URLSearchParams(output.postData).get('name'), 'Alice');
  assert.equal(maskCredentials('{ "author": "Jo" }'), '{ "author": "Jo" }');
});

test('masks multipart fields and suppresses incomplete structured bodies', () => {
  const type = 'multipart/form-data; boundary="example"';
  const form = [
    '--example', 'Content-Disposition: form-data; name="password"', '', 'multiline\r\nsecret',
    '--example', 'Content-Disposition: form-data; name="person[apiToken]"', '', 'hidden',
    '--example', 'Content-Disposition: form-data; name="product"', '', 'Kettle', '--example--', '',
  ].join('\r\n');
  const safe = maskBody(form, type);
  assert.ok(safe);
  assert.doesNotMatch(safe, /multiline|secret|hidden/);
  assert.match(safe, /\[redacted 17 chars\]/);
  assert.match(safe, /Kettle\r\n--example--\r\n$/);
  assert.equal(maskBody(form.slice(0, -10), type), undefined);
  assert.equal(maskBody(form, 'multipart/form-data'), undefined);
  assert.equal(maskBody('{"token":"secret', 'application/problem+json'), undefined);
  assert.equal(maskBody('name=example&pass%zz=secret', 'application/x-www-form-urlencoded'), undefined);
  assert.match(maskBody('name=example&pass=secret', 'application/x-www-form-urlencoded')!, /pass=%5Bredacted/);
});

test('recognizes small text response MIME types and masks each NDJSON record', () => {
  for (const mime of ['application/x-ndjson', 'application/ndjson', 'application/problem+json',
    'image/svg+xml', 'text/event-stream; charset=utf-8']) assert.equal(isTextMime(mime), true, mime);
  assert.equal(isTextMime('application/octet-stream'), false);
  const body = '{"token":"first"}\n{"password":"second","saved":true}\n';
  assert.equal(maskBody(body, 'application/x-ndjson'), '{"token":"[redacted 5 chars]"}\n{"password":"[redacted 6 chars]","saved":true}\n');
  assert.equal(maskBody(body + '{"token":"third"', 'application/x-ndjson'), undefined);
});
