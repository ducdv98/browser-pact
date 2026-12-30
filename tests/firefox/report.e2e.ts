import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { SpaceSummary } from '../../shared/protocol.ts';
import { until } from '../unit/firefox-fixture.ts';
import { devtoolsSite } from './devtools-fixture.ts';
import { firefoxHarness } from './harness.ts';
import { firefoxPerson } from './person.ts';

async function setup(t: TestContext) {
  const site = await devtoolsSite(t);
  const harness = await firefoxHarness(t);
  const agent = await harness.agent('Reporter');
  async function call<T = any>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const reply = await agent.call(name, args);
    assert.equal(reply.isError, false, `${name} ${JSON.stringify(args)}: ${reply.text}`);
    return (reply.text.startsWith('{') ? JSON.parse(reply.text) : reply.text) as T;
  }
  const space = await call<SpaceSummary & { tabId: number }>('spaces_create', { name: 'Report', url: site.url });
  const { tabId } = space;
  await call('browser_navigate', { tabId, url: site.url });
  const report = <T = any>(args: object) => call<T>('browser_report', { tabId, ...args });
  const click = (target: string) => call('browser_click', { tabId, target, button: 'left', clickCount: 1 });
  const person = firefoxPerson(t);
  const control = async (expected: SpaceSummary['control']) => {
    await until(async () => (await call<{ spaces: SpaceSummary[] }>('spaces_list')).spaces[0].control === expected || undefined,
      `the Space to be ${expected}`, t.signal);
  };
  const toggle = async (expected: SpaceSummary['control']) => {
    await person.press('Alt_L', 'Shift_L', 'k');
    await control(expected);
  };
  return { site, harness, agent, call, report, click, person, tabId, space, toggle };
}

interface Saved {
  captured: { browser: string; startPage: string };
  steps: { title: string; screenshot?: string; requests: { url: string }[]; actions: { op: string }[] }[];
}

const SECRETS = ['KEY12345', 'abc123token', 'hunter2', 's3cr3tvalue', 'tok-987654'];

test('A Repro report holds the Agent’s steps, requests and screenshots, masked, and nothing from the Person’s time', { timeout: 150_000 }, async (t) => {
  const s = await setup(t);
  const { site, report, click, tabId } = s;
  await report({ action: 'start', title: 'Save fails', expected: 'It saves' });
  await report({ action: 'step', step: 'Send' });
  await click('#api');
  await site.reached('/api');
  const { requests } = await s.call<{ requests: { requestId: string; url: string; status: unknown }[] }>('browser_network',
    { tabId, urlIncludes: '/api' });
  await report({ action: 'note', requestId: requests[0].requestId, purpose: 'the save', note: 'Answers with a token' });
  await report({ action: 'step', step: 'Read' });
  await click('#data');
  await site.reached('/data');

  await s.toggle('USER_CONTROL');
  // What the page does while the Person has it.
  site.tell('moved');
  await site.reached('/moved');
  site.tell('broken');
  await site.reached('/drop');
  await delay(500);
  const refused = await s.agent.call('browser_report', { tabId, action: 'step', step: 'Spy' });
  assert.match(refused.text, /^USER_IN_CONTROL:/);
  const during = await report<{ dir: string }>({ action: 'export' });
  const meanwhile = await readFile(join(during.dir, 'report.md'), 'utf8');
  assert.match(meanwhile, /Closing screenshot unavailable/);
  assert.doesNotMatch(meanwhile, /\/moved|\/drop/);
  await s.toggle('AGENT_CONTROL');

  await click('#log');
  await site.reached('/logged');
  await delay(500);
  await s.call('browser_run', { tabId, script: "await step('From a script'); await click('#data');" });
  await report({ action: 'step', step: 'Look', expect: 'Saved' });
  const { dir } = await report<{ dir: string }>({ action: 'export' });
  assert.ok(dir.startsWith(join(s.harness.stateFolder, 'reports')), dir);
  const files = await readdir(dir);
  const json = await readFile(join(dir, 'report.json'), 'utf8');
  const markdown = await readFile(join(dir, 'report.md'), 'utf8');
  for (const secret of SECRETS) assert.ok(!json.includes(secret) && !markdown.includes(secret), secret);
  const saved = JSON.parse(json) as Saved;
  assert.match(saved.captured.browser, /^Firefox 1\d\d$/);
  assert.equal(saved.captured.startPage, site.url);
  assert.deepEqual(saved.steps.map(({ title }) => title), ['Send', 'Read', 'From a script', 'Look']);
  const urls = saved.steps.map(({ requests }) => requests.map(({ url }) => new URL(url).pathname)
    // What the page asks by itself, to hear what the test wants of it.
    .filter((path) => path !== '/command'));
  assert.deepEqual(urls[0], ['/api']);
  assert.ok(urls[1].includes('/data') && urls[1].includes('/logged'), JSON.stringify(urls));
  assert.ok(urls[2].includes('/data'), JSON.stringify(urls));
  assert.ok(urls.flat().every((path) => path !== '/moved' && path !== '/drop'), JSON.stringify(urls));
  assert.match(json, /"items\\?":\s*2/);
  assert.deepEqual(saved.steps[0].actions.map(({ op }) => op), ['click']);
  for (const step of saved.steps) {
    assert.ok(step.screenshot && files.includes(step.screenshot), `${step.title}: ${JSON.stringify(files)}`);
    assert.equal((await readFile(join(dir, step.screenshot))).subarray(1, 4).toString(), 'PNG');
  }
});

test('A Repro report is frozen when the browser is lost', { timeout: 120_000 }, async (t) => {
  const s = await setup(t);
  await s.report({ action: 'start', title: 'Lost' });
  await s.report({ action: 'step', step: 'Open' });
  process.kill((await s.harness.processes()).broker, 'SIGKILL');
  await until(async () => {
    const reply = await s.agent.call('browser_report', { tabId: s.tabId, action: 'update', title: 'Later' });
    return reply.isError && /frozen/.test(reply.text) || undefined;
  }, 'the report to be frozen', t.signal);
});
