import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { SpaceSummary } from '../../shared/protocol.ts';
import { jsonLines, within } from '../unit/broker-wire.ts';
import { firefoxSecret, until } from '../unit/firefox-fixture.ts';
import { devtoolsSite } from './devtools-fixture.ts';
import { firefoxHarness } from './harness.ts';
import { firefoxPerson } from './person.ts';

const required: Record<string, object> = { browser_click: { button: 'left', clickCount: 1 } };

async function setup(t: TestContext, { open = true } = {}) {
  const site = await devtoolsSite(t);
  const harness = await firefoxHarness(t);
  const agent = await harness.agent('Devtools');
  async function call<T = any>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const reply = await agent.call(name, { ...required[name], ...args });
    assert.equal(reply.isError, false, `${name} ${JSON.stringify(args)}: ${reply.text}`);
    return (reply.text.startsWith('{') ? JSON.parse(reply.text) : reply.text) as T;
  }
  async function refuses(name: string, args: Record<string, unknown>, error: RegExp) {
    const reply = await agent.call(name, { ...required[name], ...args });
    assert.equal(reply.isError, true, `${name}: ${reply.text}`);
    assert.match(reply.text, error);
  }
  const space = await call<SpaceSummary & { tabId: number }>('spaces_create', { name: 'Devtools', ...(open ? { url: site.url } : {}) });
  const { tabId, spaceId } = space;
  if (open) await call('browser_navigate', { tabId, url: site.url });
  const click = (target: string) => call('browser_click', { tabId, target });
  const snapshot = () => call<string>('browser_snapshot', { tabId, scope: 'full_page' });
  /** Waits until the Snapshot shows a match. */
  const shows = (pattern: RegExp) => until(async () => {
    const text = await snapshot();
    return pattern.test(text) ? text : undefined;
  }, `the page to show ${pattern}`, t.signal);
  return { site, harness, agent, call, refuses, tabId, spaceId, click, snapshot, shows };
}

type Setup = Awaited<ReturnType<typeof setup>>;
type Listed = { requestId: string; method: string; url: string; type: string; status: number | string; ms?: number };

const list = async ({ call, tabId }: Setup, filters: object = {}) =>
  (await call<{ requests: Listed[] }>('browser_network', { tabId, ...filters })).requests;

/** The request to a path, once it has ended. */
const request = (s: Setup, path: string, t: TestContext) => until(async () =>
  (await list(s, { urlIncludes: path })).find((entry) => entry.status !== 'pending'), `a finished request to ${path}`, t.signal);

test('browser_network lists, reads and clears a tab’s requests, with credentials masked', { timeout: 120_000 }, async (t) => {
  const s = await setup(t);
  const { call, tabId, click } = s;
  const receipt = await click('#api');
  assert.ok(receipt.requests?.some((entry: Listed) => entry.method === 'POST' && entry.url.includes('/api') && entry.status === 200),
    JSON.stringify(receipt));
  assert.doesNotMatch(JSON.stringify(receipt), /KEY12345/);

  const posted = await request(s, '/api', t);
  assert.partialDeepStrictEqual(posted, { method: 'POST', type: 'Fetch', status: 200 });
  assert.equal(typeof posted.ms, 'number');
  assert.match(posted.url, /\/api\?q=shoes&api_key=%5Bredacted\+8\+chars%5D$/);
  assert.doesNotMatch(posted.url, /KEY12345/);

  const detail = await call('browser_network', { tabId, action: 'get', requestId: posted.requestId });
  const text = JSON.stringify(detail);
  for (const secret of ['KEY12345', 'abc123token', 'hunter2', 's3cr3tvalue', 'tok-987654']) assert.ok(!text.includes(secret), `${secret} in ${text}`);
  assert.equal(detail.requestHeaders.authorization, 'Bearer [redacted 11 chars]');
  assert.equal(detail.responseHeaders['set-cookie'] ?? detail.responseHeaders['Set-Cookie'], 'sessionid=[redacted 11 chars]; Path=/');
  assert.equal(detail.mimeType, 'application/json');
  assert.match(detail.postData, /"user":"ann"/);
  assert.match(detail.body.body, /"items":2/);
  assert.equal(detail.body.base64Encoded, false);
  assert.equal('body' in await call('browser_network', { tabId, action: 'get', requestId: posted.requestId, includeBody: false }), false);

  // The cookie that the response set goes with the next request, and is masked there too.
  await click('#data');
  const data = await request(s, '/data', t);
  const headers = (await call('browser_network', { tabId, action: 'get', requestId: data.requestId })).requestHeaders;
  assert.match(headers.Cookie, /sessionid=\[redacted 11 chars\]/);

  await click('#moved');
  await until(async () => (await list(s, { urlIncludes: '/moved' })).find((entry) => entry.status === 302), 'the redirect', t.signal);
  await click('#broken');
  const failed = await until(async () => (await list(s, { failedOnly: true })).find((entry) => entry.url.includes('/drop')),
    'the failed request', t.signal);
  assert.match(String(failed.status), /^failed: /);
  assert.partialDeepStrictEqual(await list(s, { type: 'document', urlIncludes: '/frame' }), [{ method: 'GET', status: 200 }]);
  assert.deepEqual((await list(s, { status: 302 })).map((entry) => entry.status), [302]);
  assert.equal((await list(s, { limit: 1 })).length, 1);

  // The requests of the first page that a blank tab shows are there too.
  const { tabId: blank } = await call<{ tabId: number }>('browser_tabs', { action: 'new', spaceId: s.spaceId });
  await call('browser_navigate', { tabId: blank, url: s.site.url });
  await until(async () => (await call<{ requests: Listed[] }>('browser_network', { tabId: blank, type: 'Document' }))
    .requests.find((entry) => entry.url === s.site.url), 'the first page of a blank tab', t.signal);

  assert.partialDeepStrictEqual(await call('browser_network', { tabId, action: 'clear' }), { cleared: true });
  await s.refuses('browser_network', { tabId, action: 'get', requestId: posted.requestId }, /^BAD_REQUEST/);
  assert.equal((await list(s, { urlIncludes: '/api' })).length, 0);

  const other = await s.harness.agent('Other');
  for (const name of ['browser_network', 'browser_console']) {
    const reply = await other.call(name, { tabId });
    assert.equal(reply.isError, true, reply.text);
    assert.match(reply.text, /^NOT_OWNER/);
  }
});

test('browser_console reads messages and exceptions of the page and its frames, with credentials masked', { timeout: 120_000 }, async (t) => {
  const s = await setup(t);
  const { call, tabId, click, snapshot } = s;
  await click('#log');
  type Entry = { seq: number; kind: string; level: string; text: string; url?: string; stack?: unknown };
  const read = (filters: object = {}) => call<{ entries: Entry[]; latestSeq: number }>('browser_console', { tabId, ...filters });
  const { entries, latestSeq } = await until(async () => {
    const reply = await read();
    return reply.entries.some((entry) => entry.kind === 'exception') ? reply : undefined;
  }, 'the exception', t.signal);
  assert.partialDeepStrictEqual(entries.map(({ kind, level, text }) => [kind, level, text]), [
    ['console', 'log', 'hello 42'], ['console', 'warning', 'careful'], ['console', 'error', 'broke'],
  ]);
  assert.ok(entries.some((entry) => entry.kind === 'exception' && entry.level === 'error' && /thrown here/.test(entry.text) && entry.stack));
  assert.ok(entries.some((entry) => /"user":"ann"/.test(entry.text)));
  assert.doesNotMatch(JSON.stringify(entries), /hunter2/);
  assert.equal(entries.at(-1)!.seq, latestSeq);
  assert.deepEqual((await read({ level: 'warning' })).entries.map((entry) => entry.text), ['careful']);
  assert.deepEqual((await read({ sinceSeq: latestSeq })).entries, []);

  // A message of a frame of another origin.
  const buttons = (await snapshot()).split('\n').filter((line) => /button "log"/.test(line)).map((line) => line.match(/@\d+/)![0]);
  await click(buttons[1]);
  await until(async () => (await read({ sinceSeq: latestSeq })).entries.find((entry) => entry.text === 'hello 42'), 'the frame’s message', t.signal);
});

test('browser_intercept mocks and blocks requests of the tab and its frames, from a blank tab on', { timeout: 120_000 }, async (t) => {
  const s = await setup(t, { open: false });
  const { site, call, tabId, click, shows, snapshot } = s;
  type Rule = { id: string; urlPattern: string };
  const rules = async (args: object) => (await call<{ rules: Rule[] }>('browser_intercept', { tabId, ...args })).rules;
  await rules({ action: 'add', urlPattern: '*/data', status: 201, body: 'mocked answer', contentType: 'text/plain',
    headers: { 'access-control-allow-origin': '*' } });
  await rules({ action: 'add', urlPattern: '*/mocked-pa?e', body: '<title>mock</title><main>A page from a rule</main>', contentType: 'text/html' });
  const [, , blocked] = await rules({ action: 'add', urlPattern: '*/api*', block: true });
  assert.equal((await rules({ action: 'list' })).length, 3);

  await call('browser_navigate', { tabId, url: site.url + 'mocked-page' });
  await shows(/A page from a rule/);
  assert.equal(site.count('/mocked-page'), 0);

  await call('browser_navigate', { tabId, url: site.url });
  await click('#data');
  await shows(/data 201 mocked answer/);
  const frame = (await snapshot()).split('\n').filter((line) => /button "data"/.test(line)).map((line) => line.match(/@\d+/)![0]);
  await click(frame[1]);
  await until(async () => ((await snapshot()).match(/data 201 mocked answer/g)?.length === 2) || undefined, 'the frame’s mock', t.signal);
  await click('#api');
  await shows(/api failed/);
  assert.equal(site.count('/data') + site.count('/api'), 0, site.seen.join());
  assert.match(String((await request(s, '/api', t)).status), /^failed: /);

  assert.equal((await rules({ action: 'remove', ruleId: blocked.id })).length, 2);
  await s.refuses('browser_intercept', { tabId, action: 'remove', ruleId: blocked.id }, /^BAD_REQUEST: No rule matches/);
  await s.refuses('browser_intercept', { tabId, action: 'add' }, /^BAD_REQUEST/);
  await click('#api');
  await shows(/api 200/);
  assert.deepEqual(await rules({ action: 'clear' }), []);
  await click('#data');
  await shows(/data 200 from the server/);
});

test('setting rules and emulation on a page written into a blank tab leaves what it holds', { timeout: 120_000 }, async (t) => {
  const s = await setup(t);
  const { call, click } = s;
  await click('#written');
  const popup = await until(async () => (await call<{ spaces: SpaceSummary[] }>('spaces_list')).spaces[0].tabs
    .find((tab) => tab.tabId !== s.tabId), 'the written tab', t.signal);
  await call('browser_emulate', { tabId: popup.tabId, width: 500, height: 400 });
  await call('browser_intercept', { tabId: popup.tabId, action: 'add', urlPattern: '*/api*', block: true });
  assert.match(await call<string>('browser_snapshot', { tabId: popup.tabId, scope: 'full_page' }), /written by the page/);
});

test('browser_emulate changes what Firefox can change, and says what it cannot', { timeout: 120_000 }, async (t) => {
  const s = await setup(t);
  const { site, call, tabId, click, shows } = s;
  const emulate = (args: object) => call<{ emulation: Record<string, unknown> | null; unavailable?: string[] }>('browser_emulate', { tabId, ...args });
  const native = await site.sees(() => true, 'the view');

  const phone = await emulate({ device: 'iPhone 15', colorScheme: 'dark' });
  assert.deepEqual(phone.unavailable, ['touch']);
  assert.partialDeepStrictEqual(phone.emulation, { width: 393, height: 852, deviceScaleFactor: 3, colorScheme: 'dark' });
  assert.equal('touch' in phone.emulation!, false);
  await site.sees((env) => env === '393,852,3,true,true,iPhone', 'the phone');
  await click('#data');
  await shows(/data 200 from the server/);

  for (const args of [{ touch: true }, { width: 500, height: 500, mobile: true }]) {
    await s.refuses('browser_emulate', { tabId, ...args }, /^UNSUPPORTED: .*(touch|mobile).*unavailable in Firefox/i);
  }
  await site.sees((env) => env.startsWith('393,852,'), 'the phone still');

  await emulate({ width: 740, height: 510, deviceScaleFactor: 2, userAgent: 'Fixture/1.0', colorScheme: 'light', mobile: false, touch: false });
  await site.sees((env) => env === '740,510,2,false,true,Fixture/1.0', 'the size');
  await emulate({ offline: true });
  await shows(/env 740,510,2,false,false/);
  await click('#data');
  await shows(/data failed/);

  assert.deepEqual(await emulate({ reset: true }), { emulation: null });
  await site.sees((env) => env === native, 'the view as before');
});

test('Take over, hand-off and Stop lift interception and emulation, and nothing of the Person’s is recorded', { timeout: 120_000 }, async (t) => {
  const s = await setup(t);
  const { site, call, refuses, tabId, spaceId, click, shows } = s;
  const person = firefoxPerson(t);
  const native = await site.sees(() => true, 'the view');
  const view = await site.view();
  await call('browser_intercept', { tabId, action: 'add', urlPattern: '*/data', body: 'mocked answer' });
  await call('browser_emulate', { tabId, width: 500, height: 400, colorScheme: 'dark' });
  const applied = () => site.sees((env) => env.startsWith('500,400,') && env.includes(',true,'), 'the emulation');
  const lifted = () => site.sees((env) => env === native, 'the emulation lifted');
  /** The page asks for the data by itself, and the request must reach the server. */
  async function free() {
    const before = site.count('/data');
    site.tell('data');
    await site.reached('/data', before + 1);
  }
  async function held() {
    const before = site.count('/data');
    await click('#data');
    await shows(/data 200 mocked answer/);
    assert.equal(site.count('/data'), before);
  }
  await applied();
  await held();

  const takeOver = () => person.press('Alt_L', 'Shift_L', 'k');
  await person.click({ x: view.x + 300, y: view.y + 300 });
  await takeOver();
  await until(async () => (await call<{ spaces: SpaceSummary[] }>('spaces_list')).spaces[0].control === 'USER_CONTROL' || undefined, 'Take over', t.signal);
  await lifted();
  site.tell('log');
  // Before the page is told anything else.
  await site.reached('/logged');
  await free();
  for (const [name, args] of [
    ['browser_network', {}], ['browser_console', {}], ['browser_emulate', { reset: true }],
    ['browser_intercept', { action: 'add', urlPattern: '*' }],
  ] as const) await refuses(name, { tabId, ...args }, /^USER_IN_CONTROL/);

  await takeOver();
  await call('space_wait_for_control', { spaceId, timeoutMs: 20_000 });
  await applied();
  await held();
  const { entries } = await call<{ entries: { text: string }[] }>('browser_console', { tabId });
  assert.deepEqual(entries.filter((entry) => entry.text === 'careful'), [], 'a message from the Person’s time');
  assert.equal((await list(s, { urlIncludes: '/data' })).filter((entry) => entry.status === 200).length, 2, 'the Person’s request is listed');

  await call('space_handoff', { spaceId, reason: 'Sign in' });
  await lifted();
  await free();
  await call('space_resume', { spaceId });
  await applied();
  await held();

  // Stop is the last button of the Dock, in the corner.
  const { x, y, width, height } = await site.view();
  await person.click({ x: x + width - 45, y: y + height - 30 });
  await lifted();
  await free();
  await refuses('browser_network', { tabId }, /^STOPPED/);
});

/** Has the page ask for something while nobody answers for paused requests, so that the request stays paused. */
async function pausedRequest(t: TestContext, prepare?: (site: Awaited<ReturnType<typeof devtoolsSite>>) => void) {
  const s = await setup(t);
  const native = await s.site.sees(() => true, 'the view');
  await s.call('browser_intercept', { tabId: s.tabId, action: 'add', urlPattern: '*/api*', block: true });
  await s.call('browser_emulate', { tabId: s.tabId, width: 500, height: 400 });
  await s.site.sees((env) => env.startsWith('500,400,'), 'the emulation');
  const processes = await s.harness.processes();
  if (prepare) {
    prepare(s.site);
    await delay(1_000);
  }
  s.site.tell('later');
  await delay(800);
  process.kill(processes.broker, 'SIGSTOP');
  t.after(() => { try { process.kill(processes.broker, 'SIGKILL'); } catch { /* It has gone. */ } });
  await delay(1_500);
  assert.equal(s.site.count('/data'), 0, 'the request is not paused');
  return { ...s, native, processes };
}

test('a lost Broker lifts interception and emulation and lets paused requests go', { timeout: 120_000 }, async (t) => {
  const s = await pausedRequest(t);
  // Another Broker takes its place at the holder.
  const socket = createConnection(join(s.harness.stateFolder, 'run', 'firefox-holder.sock'));
  t.after(() => socket.destroy());
  await within(once(socket, 'connect'), 'the holder socket');
  const holder = jsonLines(socket);
  holder.send({ t: 'hello', secret: await firefoxSecret(s.processes.browser) });
  assert.partialDeepStrictEqual(await holder.receive(), { t: 'welcome' });
  await s.site.reached('/data');
  await s.site.sees((env) => env === s.native, 'the emulation lifted');
  s.site.tell('api');
  await s.site.reached('/api');
});

/** The selected tabs' titles, which the desktop shows without asking anything of a page. */
function windowTitles() {
  const x = (...args: string[]) => spawnSync('xprop', args, { encoding: 'utf8', timeout: 5_000 }).stdout;
  return (x('-root', '_NET_CLIENT_LIST').match(/0x[0-9a-f]+/g) ?? []).map((id) => x('-id', id, '_NET_WM_NAME')).join('');
}

// Nothing can reach Firefox without the holder, so the tab stays as it is, with what the Person has typed in it.
// The Dock on it then tells the Person to restart Firefox. Its words are covered in tests/unit/firefox-lost.test.ts.
test('after a lost Session holder the Shield comes down, the Dock shows and the tab is left as it is', { timeout: 120_000 }, async (t) => {
  const s = await pausedRequest(t, (site) => site.tell('watch'));
  const { holder, broker, browser } = s.processes;
  const loads = s.site.count('/');
  assert.match(windowTitles(), /shield=up/);
  try {
    process.kill(holder, 'SIGKILL');
    process.kill(broker, 'SIGCONT');
    await until(async () => windowTitles().includes('shield=down dock=shown') || undefined,
      `the Shield to come down and the Dock to show: ${windowTitles()}`, t.signal);
    await delay(1_000);
    assert.equal(s.site.count('/'), loads, 'the page was loaded again');
    assert.equal(s.site.count('/data'), 0, 'the paused request went on');
    assert.match(windowTitles(), /shield=down dock=shown width=500/);
    // Last: the Broker tries to start Firefox again for this, which the running one can answer with a new tab.
    const refused = await s.agent.call('spaces_list');
    assert.equal(refused.isError, true, refused.text);
  } finally {
    process.kill(-browser, 'SIGTERM');
    await until(async () => {
      try { process.kill(browser, 0); } catch { return true; }
    }, 'Firefox to exit', AbortSignal.timeout(5_000));
  }
});
