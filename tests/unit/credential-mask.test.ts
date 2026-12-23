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

const base64 = (value: string | Uint8Array) => Buffer.from(value).toString('base64');
const multipart = (parts: [headers: string, value: string][], end = '--example--\r\n') =>
  parts.map(([headers, value]) => `--example\r\nContent-Disposition: form-data; ${headers}\r\n\r\n${value}\r\n`).join('') + end;

test('masks multipart fields in raw results and keeps every other byte', () => {
  const body = multipart([
    ['name="item"', 'kettle'], ['name="password"', 'two\r\nlines'], ['name="user[token]"', 'abc'],
    ['filename="a; name=item.txt"; name="secret"', 'file text'], ['name=otp', '123456'],
    ['name="details"\r\nContent-Type: application/json', '{"apiKey":"abc","n":1}'],
    ['name="data"\r\nContent-Type: application/x-www-form-urlencoded', '$a=1&token=form-secret'],
    ['name="photo"; filename="token.png"\r\nContent-Type: image/png', '\0\x01binary'],
  ]);
  const expected = body.replace('two\r\nlines', '[redacted 10 chars]').replace('\r\nabc\r\n', '\r\n[redacted 3 chars]\r\n')
    .replace('file text', '[redacted 9 chars]').replace('123456', '[redacted 6 chars]').replace('"abc"', '"[redacted 3 chars]"')
    .replace('form-secret', '%5Bredacted+11+chars%5D');
  assert.deepEqual(maskCredentials({ postData: body }), { postData: expected });
  // Chrome splits a form with files into entries, so a later entry starts at a line end.
  assert.deepEqual(maskCredentials({ postDataEntries: [{ bytes: base64('\r\n' + body) }] }),
    { postDataEntries: [{ bytes: base64('\r\n' + expected) }] });
  assert.equal(maskCredentials(multipart([['name="password"', 'abcdef']], '').slice(0, -5)),
    '--example\r\nContent-Disposition: form-data; name="password"\r\n\r\n[redacted 3 chars]');
});

test('ends multipart fields only at the real boundary and leaves binary files alone', () => {
  const expected = (value: string) => multipart([['name="password"', `[redacted ${value.length} chars]`]]);
  const value = 'one\r\n--example-two\r\nthree';
  assert.equal(maskCredentials(multipart([['name="password"', value]])), expected(value));
  assert.equal(maskCredentials('preamble\r\n' + multipart([['name="password"', 'abc']])), 'preamble\r\n' + expected('abc'));
  const mixed = (token: string) => Buffer.from(multipart([
    ['name="file"; filename="a.bin"\r\nContent-Type: application/octet-stream', '{"token":"x"}\0\xff'],
    ['name="details"', `{"note":"\\u0100","token":"${token}"}`],
  ]), 'latin1').toString('base64');
  assert.deepEqual(maskCredentials({ body: mixed('abc'), base64Encoded: true }), { body: mixed('[redacted 3 chars]'), base64Encoded: true });
});

test('masks text in base64 bodies and keeps binary bodies intact', () => {
  const masked = (body: string, name = 'body') => (maskCredentials({ [name]: body, base64Encoded: true }) as Record<string, string>)[name];
  assert.equal(masked(base64('{"password":"é1","n":1}')), base64('{"password":"[redacted 2 chars]","n":1}'));
  assert.equal(masked(base64('a=1&password=abc'), 'content'), base64('a=1&password=%5Bredacted+3+chars%5D'));
  assert.equal(masked(base64('{"token":"abc"'), 'data'), base64('{"token":"[redacted 3 chars]"'));
  const latin = (value: string) => Buffer.from(value, 'latin1').toString('base64');
  assert.equal(masked(latin('{"city":"Orléans","token":"abc"')), latin('{"city":"Orléans","token":"[redacted 3 chars]"'));
  for (const mark of ['', '\ufeff']) for (const swap of [false, true]) {
    const utf16 = (value: string) => {
      const bytes = Buffer.from(mark + value, 'utf16le');
      return base64(swap ? bytes.swap16() : bytes);
    };
    assert.equal(masked(utf16('{"token":"abc"}')), utf16('{"token":"[redacted 3 chars]"}'));
  }
  assert.deepEqual(maskCredentials({ response: { body: base64('{"token":"abc"}') } }), { response: { body: base64('{"token":"[redacted 3 chars]"}') } });
  const png = base64(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0xff]));
  for (const body of [png, base64('password'), base64('plain text'), 'not base64!', '']) assert.equal(masked(body), body);
  assert.equal(masked(latin('{"city":"é","token":"abc"}'), 'postData'), latin('{"city":"é","token":"[redacted 3 chars]"}'));
  assert.deepEqual(maskCredentials({ dataLength: 15, data: base64('{"token":"abc"}') }),
    { dataLength: 15, data: base64('{"token":"[redacted 3 chars]"}') });
  assert.deepEqual(maskCredentials({ opcode: 2, payloadData: base64('{"token":"abc"}') }),
    { opcode: 2, payloadData: base64('{"token":"[redacted 3 chars]"}') });
});

test('masks UTF-16 bodies that Chrome gives as text with a zero beside each character', () => {
  for (const wide of [(text: string) => text.replace(/[^]/g, '$&\0'), (text: string) => text.replace(/[^]/g, '\0$&')]) {
    assert.deepEqual(maskCredentials({ postData: wide('a=1&token=abc') }), { postData: wide('a=1&token=%5Bredacted+3+chars%5D') });
    assert.equal(maskBody(wide('a=1&token=abc'), 'application/x-www-form-urlencoded'), wide('a=1&token=%5Bredacted+3+chars%5D'));
    assert.equal(maskBody(wide('{"token":"abc'), 'application/json'), undefined);
    assert.equal(maskCredentials(wide('hello')), wide('hello'));
  }
  // U+2031 is two ASCII bytes, so it has no zero.
  assert.equal(maskCredentials('a\0=\0\x31\x20&\0t\0o\0k\0e\0n\0=\0b\0'),
    'a\0=\0\x31\x20&\0' + 'token=%5Bredacted+1+chars%5D'.replace(/./g, '$&\0'));
});

test('masks JSON that does not parse as one value', () => {
  const cases = [
    ['{"a":1}\n{"token":"abc"}\n', '{"a":1}\n{"token":"[redacted 3 chars]"}\n'],
    ['{"a":"b","password":"ab\\"c', '{"a":"b","password":"[redacted 4 chars]"'],
    ['{"password":"ab\\\\","a":"b"', '{"password":"[redacted 3 chars]","a":"b"'],
    ['{"pass\\u0077ord" : 1234, "a": 1', '{"pass\\u0077ord" : "[redacted 4 chars]", "a": 1'],
    ['{"auth":{"x":["}",1]},"a":[1', '{"auth":"[redacted 13 chars]","a":[1'],
    ['{"auth":{"x":["}",1', '{"auth":"[redacted 11 chars]"'],
    [')]}\',\n{"token":"abc"}', ')]}\',\n{"token":"[redacted 3 chars]"}'],
    ['{"a":"{\\"token\\":\\"abc\\",\\"b\\":1}",', '{"a":"{\\"token\\":\\"[redacted 3 chars]\\",\\"b\\":1}",'],
    [`for(;;);${JSON.stringify({ note: 'Use "token": "x"' })}`, `for(;;);${JSON.stringify({ note: 'Use "token": "x"' })}`],
    ['\ufeff{"token":"abc","note":"Use \\"token\\": \\"x\\""}', '\ufeff{"token":"[redacted 3 chars]","note":"Use \\"token\\": \\"x\\""}'],
    ['{"password\\n":"abc",', '{"password\\n":"[redacted 3 chars]",'],
    ['{"author":"Jo","max_tokens":5,', '{"author":"Jo","max_tokens":5,'],
  ];
  for (const [body, expected] of cases) assert.equal(maskCredentials(body), expected);
  const deep = '['.repeat(50_000) + '{"token":"abc"}' + ']'.repeat(50_000);
  assert.doesNotMatch(maskCredentials(deep) as string, /abc/);
});

test('masks form bodies by their content type and keeps the other fields as sent', () => {
  const headers = { 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8' };
  assert.deepEqual(maskCredentials({ headers, postData: 'first name=a%20b&$password=abc&n=~' }),
    { headers, postData: 'first name=a%20b&$password=%5Bredacted+3+chars%5D&n=~' });
  assert.deepEqual(maskCredentials({ headers, postData: '[filter]=a&token=abc', postDataEntries: [{ bytes: base64('$a=1&token=abc') }] }),
    { headers, postData: '[filter]=a&token=%5Bredacted+3+chars%5D', postDataEntries: [{ bytes: base64('$a=1&token=%5Bredacted+3+chars%5D') }] });
  const plain = { 'Content-Type': 'text/plain' };
  assert.deepEqual(maskCredentials({ headers: plain, postData: 'first name=Jo\r\nmore text\r\npassword=abc\r\n' }),
    { headers: plain, postData: 'first name=Jo\r\nmore text\r\npassword=[redacted 3 chars]\r\n' });
  assert.equal(maskBody('first name=Jo\r\npassword=abc\r\n', 'text/plain'), 'first name=Jo\r\npassword=[redacted 3 chars]\r\n');
  assert.equal(maskCredentials('*id=1&token=abc'), '*id=1&token=%5Bredacted+3+chars%5D');
  assert.equal(maskCredentials('variables=%7B%22password%22%3A%22abc%22%7D&q=a%20b'),
    `variables=${encodeURIComponent('{"password":"[redacted 3 chars]"}').replaceAll('%20', '+')}&q=a%20b`);
  assert.equal(maskCredentials('item=kettle\r\npassword=a b=c\r\n'), 'item=kettle\r\npassword=[redacted 5 chars]\r\n');
});

test('masks header text, nameless cookies and URLs without an http scheme', () => {
  assert.deepEqual(maskCredentials({ headersText: 'HTTP/1.1 200 OK\r\nSet-Cookie: a=b; Path=/\r\nX-Api-Key: abc\r\nDate: now\r\n\r\n' }),
    { headersText: 'HTTP/1.1 200 OK\r\nSet-Cookie: a=[redacted 1 chars]; Path=/\r\nX-Api-Key: [redacted 3 chars]\r\nDate: now\r\n\r\n' });
  assert.deepEqual(maskCredentials({ headersText: 'X-Api-Key: abc\r\n def\r\nDate: now\r\n' }),
    { headersText: 'X-Api-Key: [redacted 9 chars]\r\nDate: now\r\n' });
  assert.deepEqual(maskCredentials({ cookie: 'abc; b=c' }), { cookie: '[redacted 3 chars]; b=[redacted 1 chars]' });
  assert.equal(maskCredentials('wss://example.com/live?token=abc'), 'wss://example.com/live?token=%5Bredacted+3+chars%5D');
  assert.deepEqual(maskCredentials({ location: '../next?token=abc', urlFragment: '#a=1&token=abc' }),
    { location: '../next?token=%5Bredacted+3+chars%5D', urlFragment: '#a=1&token=%5Bredacted+3+chars%5D' });
  assert.equal(maskCredentials('https://example.com/?token=1&a=2&auth=3&token=4'),
    `https://example.com/?a=2&${['token', 'token', 'auth'].map((name) => name + '=%5Bredacted+1+chars%5D').join('&')}`);
  assert.deepEqual(maskCredentials({ location: '/next?a=1&token=abc#x' }), { location: '/next?a=1&token=%5Bredacted+3+chars%5D#x' });
});

test('uses the type, the marks and the folds around a body', () => {
  const type = { 'content-type': 'application/x-www-form-urlencoded' };
  const [form, safe] = ['[a]=1&token=abc', '[a]=1&token=%5Bredacted+3+chars%5D'];
  assert.deepEqual(maskCredentials({ headers: type, base64Encoded: true, postData: base64(form) }),
    { headers: type, base64Encoded: true, postData: base64(safe) });
  for (const base64Encoded of [true, false]) {
    const reply = (body: string) => ({ requestHeaders: {}, responseHeaders: type, body: { body: base64Encoded ? base64(body) : body, base64Encoded } });
    assert.deepEqual(maskCredentials(reply(form)), reply(safe));
  }
  assert.equal(maskCredentials('\ufeffa=1&token=abc'), '\ufeffa=1&token=%5Bredacted+3+chars%5D');
  const plain = { 'content-type': 'text/plain' };
  assert.deepEqual(maskCredentials({ headers: plain, postData: 'private_key=one\r\ntwo\r\na=1\r\n' }),
    { headers: plain, postData: 'private_key=[redacted 8 chars]\r\na=1\r\n' });
  const folded = (value: string) => `--b \r\nContent-Disposition: form-data; name="a"\r\n\r\n1\r\n--b\r\nContent-Disposition: form-data;\r\n name="password"\r\n\r\n${value}\r\n--b--\r\n`;
  assert.equal(maskCredentials(folded('abc')), folded('[redacted 3 chars]'));
  assert.equal(maskCredentials('{"cookie":{"sid":"abc"},"cookies":[{"name":"sid","value":"abc"}]}'),
    '{"cookie":"[redacted 13 chars]","cookies":"[redacted 30 chars]"}');
  const cookie = (value: string) => ({ cookies: [{ name: 'a', value, domain: 'x' }], associatedCookies: [{ cookie: { name: 'a', value, domain: 'x' } }] });
  assert.deepEqual((maskCredentials(cookie('abc')) as ReturnType<typeof cookie>).cookies, cookie('[redacted 3 chars]').cookies);
  assert.deepEqual(maskCredentials({ cookies: [], cookie: null }), { cookies: [], cookie: null });
  assert.deepEqual(maskCredentials({ opcode: 1, payloadData: 'é\0' }), { opcode: 1, payloadData: 'é\0' });
});

test('returns text without credentials unchanged and stays fast on large bodies', () => {
  const plain = ['https://example.com', '/a b?c=d', '//cdn/x?a=%20', 'a=1&&b', '--x\r\nhello', '{ "a" : 1 }', '{"a":', '[note] token: x',
    'a=1\nb=2', '<p title="token">password=1</p>', 'https://example.com/?q=a b'];
  for (const text of plain) {
    assert.equal(maskCredentials(text), text);
    assert.equal((maskCredentials({ body: base64(text), base64Encoded: true }) as { body: string }).body, base64(text));
  }
  const size = 1_000_000;
  const large = [
    'x'.repeat(size), 'x\0'.repeat(size / 2), '/' + '?'.repeat(size) + ' ', '{"a":"' + 'x'.repeat(size), '{"a":' + '\\'.repeat(size), '{' + '"'.repeat(size), '{"token":' + '['.repeat(size),
    '{"a":1}\n'.repeat(size / 8) + '{', 'a='.repeat(size / 2), '--b\r\ncontent-disposition: form-data; name="a"\r\n\r\n' + '\r\n--'.repeat(size / 4),
    '--b\r\ncontent-disposition: form-data; ' + ';a="'.repeat(size / 4), 'a=1\n'.repeat(size / 4), '{"token":"' + '\\"'.repeat(size / 2),
  ];
  for (const body of large) {
    const started = performance.now();
    maskCredentials({ body, cookie: 'a=b;' + ' '.repeat(size), headersText: 'a:' + '\r\n '.repeat(size / 3), authorization: 'Bearer' + ' '.repeat(size) + 'x\r\n y' });
    maskCredentials({ body: base64(body), base64Encoded: true });
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 5_000, `${JSON.stringify(body.slice(0, 40))} took ${Math.round(elapsed)} ms`);
  }
});
