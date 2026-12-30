import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { until } from '../unit/firefox-fixture.ts';
import { BEAT, setup } from './scripts-fixture.ts';
import type { Setup } from './scripts-fixture.ts';

/** Each way of a script to go on after its call has returned. The names are what each sends while it runs. */
const LEFTOVERS = `${BEAT}
  setInterval(() => beat('interval'), 50);
  const again = () => { beat('timeout'); window.setTimeout(again, 50); };
  again();
  const frame = () => { beat('frame'); requestAnimationFrame(frame); };
  requestAnimationFrame(frame);
  const idle = () => { beat('idle'); requestIdleCallback(idle, { timeout: 50 }); };
  requestIdleCallback(idle, { timeout: 50 });
  const task = () => { beat('task'); scheduler.postTask(task, { delay: 50 }); };
  scheduler.postTask(task, { delay: 50 });
  new MutationObserver(() => beat('observer')).observe(document.querySelector('#ticks'), { childList: true });
  document.addEventListener('click', () => beat('click'));
  addEventListener('keydown', () => beat('key'), true);
  (async () => { for (;;) { await fetch('/data'); beat('fetch'); await new Promise((r) => setTimeout(r, 50)); } })();
  const request = () => { const x = new XMLHttpRequest(); x.open('GET', '/data'); x.onload = () => { beat('xhr'); setTimeout(request, 50); }; x.send(); };
  request();
  new EventSource('/events').onmessage = () => beat('stream');
  const yielding = async () => { for (;;) { await new Promise((r) => setTimeout(r, 50)); await scheduler.yield(); beat('yield'); } };
  yielding();
  'started'`;
const BEATING = ['interval', 'timeout', 'frame', 'idle', 'task', 'observer', 'fetch', 'xhr', 'stream', 'yield'];

/** Waits of which each would go on at Take over if the halt settled it: a task asked for, and reads of a reply. */
const WAITS = `${BEAT}
  const wait = async (name, what) => {
    beat(name + '-waiting');
    try { await what(); beat(name + '-after'); } catch { beat(name + '-caught'); } finally { beat(name + '-finally'); }
  };
  // A browser holds six connections to a host, so the replies that never end come from another one than the beats go to.
  const slow = async (name) => {
    const reply = await fetch('http://localhost:' + location.port + '/slow?' + name);
    beat(name + '-reading');
    return reply;
  };
  wait('posted', () => scheduler.postTask(() => {}, { delay: 3000 }));
  wait('text', async () => (await slow('text')).text());
  wait('json', async () => (await slow('json')).json());
  wait('reader', async () => { const r = (await slow('reader')).body.getReader(); for (;;) await r.read(); });
  wait('closed', async () => (await slow('closed')).body.getReader().closed);
  wait('pipe', async () => (await slow('pipe')).body.pipeTo(new WritableStream()));
  wait('each', async () => { for await (const chunk of (await slow('each')).body) beat('chunk'); });
  'started'`;
const WAITING = ['posted', 'text', 'json', 'reader', 'closed', 'pipe', 'each'];

/** Goes on for as long as it may, inside the call. */
const ENDLESS = (name: string) => `${BEAT} for (;;) { beat('${name}'); await new Promise((r) => setTimeout(r, 50)); }`;

async function leftoversStopped(s: Setup) {
  assert.deepEqual(await s.heard(), [], 'scripts went on while the Person had control');
  // What waited for the Person's input hears nothing of it. A listener can have heard the click or the keys that gave
  // the Person control.
  const heard = () => [s.site.beats.get('click'), s.site.beats.get('key')];
  const before = heard();
  await s.personClicks();
  await s.person.press('x');
  await delay(500);
  assert.deepEqual(heard(), before);
}

test('Take over stops what evaluations left running, and what they do after Give back runs again', { timeout: 120_000 }, async (t) => {
  const s = await setup(t);
  assert.equal(await s.evaluate(LEFTOVERS), 'started');
  await s.beating(...BEATING);
  await s.takeOver();
  await leftoversStopped(s);
  await s.refuses('browser_evaluate', { tabId: s.tabId, expression: '1' }, /^USER_IN_CONTROL:/);
  await s.refuses('browser_wait', { tabId: s.tabId, delayMs: 1 }, /^USER_IN_CONTROL:/);
  await s.refuses('browser_run', { tabId: s.tabId, script: 'return 1' }, /^USER_IN_CONTROL:/);
  await s.giveBack();
  assert.deepEqual(await s.heard(), [], 'stopped scripts came back with the Agent');
  await s.evaluate(`${BEAT} setInterval(() => beat('after'), 50)`);
  await s.beating('after');
});

test('Take over ends an evaluation, a wait and a script that are at work', { timeout: 180_000 }, async (t) => {
  const s = await setup(t);
  for (const [name, tool, args] of [
    ['evaluate', 'browser_evaluate', { expression: ENDLESS('evaluate') }],
    ['wait', 'browser_wait', { function: `(async () => { ${ENDLESS('wait')} })()`, timeoutMs: 60_000 }],
    // A script that acts and reads on and on, and leaves a timer behind with its first step.
    ['run', 'browser_run', { script: `
      await evaluate(\`${BEAT} setInterval(() => beat('left'), 50)\`);
      for (;;) { await evaluate(\`${BEAT} beat('run')\`); await sleep(50); }` }],
  ] as const) {
    const pending = s.agent.call(tool, { tabId: s.tabId, ...args });
    await s.beating(name);
    await s.takeOver();
    const reply = await pending;
    assert.equal(reply.isError, true, `${tool}: ${reply.text}`);
    assert.match(reply.text, /^USER_IN_CONTROL:/);
    assert.deepEqual(await s.heard(), [], `${tool} went on`);
    await s.giveBack();
  }
});

test('Stop ends a script and what it left running', { timeout: 120_000 }, async (t) => {
  const s = await setup(t);
  await s.evaluate(LEFTOVERS);
  const pending = s.agent.call('browser_evaluate', { tabId: s.tabId, expression: ENDLESS('evaluate') });
  await s.beating('evaluate', ...BEATING);
  await s.stop();
  assert.match((await pending).text, /^STOPPED:/);
  await leftoversStopped(s);
  await s.refuses('browser_evaluate', { tabId: s.tabId, expression: '1' }, /^STOPPED:/);
});

test('What scripts left running stops when the Broker is lost', { timeout: 120_000 }, async (t) => {
  const s = await setup(t);
  await s.evaluate(LEFTOVERS);
  await s.beating(...BEATING);
  process.kill((await s.harness.processes()).broker, 'SIGKILL');
  assert.deepEqual(await s.heard(), []);
});

// The limits that the documentation states. A change in Firefox or here that lifts one shows up as a failure.
test('Some of what a script started goes on after Take over', { timeout: 120_000 }, async (t) => {
  const s = await setup(t);
  await s.evaluate(`${BEAT}
    // A handler that is a property of an element, not a listener.
    document.body.onclick = () => beat('property');
    // Work that was handed to the page's own scripts.
    window.wrappedJSObject.setInterval('new Image().src = "/beat?page&" + Math.random()', 50);
    // Code that waits for what the page or the Person does.
    (async () => {
      await new Promise((resolve) => { document.body.onkeydown = resolve; });
      beat('awaited');
    })();
    'started'`);
  await s.beating('page');
  await s.takeOver();
  assert.deepEqual(await s.heard(), ['page']);
  await s.personClicks();
  await s.person.press('x');
  await delay(700);
  assert.equal(s.site.beats.get('property'), 1);
  assert.equal(s.site.beats.get('awaited'), 1);
});

test('What waits for a posted task or for the body of a reply goes no further after Take over', { timeout: 120_000 }, async (t) => {
  const s = await setup(t);
  assert.equal(await s.evaluate(WAITS), 'started');
  await until(async () => WAITING.every((name) => s.site.beats.has(`${name}-${name === 'posted' ? 'waiting' : 'reading'}`)) || undefined,
    'every wait to have begun', t.signal);
  await s.takeOver();
  // Past the delay of the task.
  await delay(3_500);
  assert.deepEqual([...s.site.beats.keys()].filter((name) => /-(after|caught|finally)$/.test(name)), []);
});
