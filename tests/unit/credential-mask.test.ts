import assert from 'node:assert/strict';
import { test } from 'node:test';
import { maskCredentials } from '../../shared/credential-mask.ts';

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
