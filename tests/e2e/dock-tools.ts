/** What the tests of the Dock share: a Person's mouse on it while the Agent acts. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import { toolResult, waitFor } from './g1-tools.ts';
import { openPage } from './g2-tools.ts';
import { extensionWorker, focusWindow } from './g3-tools.ts';
import type { Harness } from './g3-tools.ts';
import { withHarness } from './harness.ts';
import { dockOn } from './person.ts';

export const text = 'abcdefghijklmnopqrstuvwxyz'.repeat(3);
/** For the tests that click many times. Typing it takes about 2 s, and a click about 0.5 s. */
export const shortText = text.slice(0, 52);
export const away = { x: 300, y: 200 };

let pages = 0;
if (process.env.PROBE_LOAD ?? process.env.CI) for (let i = 0; i < 1; i++) {
  const busy = spawn(process.execPath, ['-e', `const p = process.ppid; for (;;) { const e = Date.now() + 500; while (Date.now() < e); if (process.ppid !== p) process.exit(); }`], { stdio: 'ignore' });
  busy.unref(); process.on('exit', () => busy.kill('SIGKILL'));
}
if (process.env.STALL) { const st = spawn(process.execPath, [process.env.STALL, String(process.pid)], { stdio: 'ignore' }); st.unref(); }
const traced = new WeakSet<Harness>();
async function trace(harness: Harness) {
  if (traced.has(harness)) return;
  traced.add(harness);
  const worker = await extensionWorker(harness);
  await worker.evaluate(`{
    globalThis.trace = [];
    const add = (...entry) => { trace.push([Date.now(), ...entry]); if (trace.length > 6000) trace.splice(0, 1000); };
    const send = chrome.debugger.sendCommand.bind(chrome.debugger);
    chrome.debugger.sendCommand = async (target, method, params) => {
      const show = method === 'Input.setIgnoreInputEvents';
      if (show) add(params.ignore ? 'close' : 'open');
      try { return await send(target, method, params); } finally { if (show) add(params.ignore ? 'closed' : 'opened'); }
    };
    chrome.runtime.onConnect.addListener((port) => {
      const f = port.sender?.frameId; const post = port.postMessage.bind(port);
      try { port.postMessage = (m) => { if (m?.type === 'state') add(f, 'front=' + m.state?.front); else if (m?.type !== 'cursor') add(f, '>' + m?.type, m?.id ?? '', m?.paint ? 'PAINT' : ''); return post(m); }; } catch (e) { add('nowrap', String(e)); }
      port.onMessage.addListener((m) => { if (m?.type === 'gate-reply') add(f, '<', m.id); });
    });
    chrome.runtime.onConnect.addListener((port) => port.onMessage.addListener((m) => {
      if (['dock-pointer', 'human-press', 'human-button', 'mouse-moved', 'action'].includes(m?.type)) add(port.sender?.frameId, JSON.stringify(m));
    }));
    chrome.windows.onFocusChanged.addListener((id) => add('focus', id));
  }`);
  (globalThis as any).dumpTrace = async () => {
    const all = await worker.evaluate<any[]>('trace').catch(() => []);
    const marks = ((globalThis as any).marks ?? []) as any[];
    const at = marks.findLast(([, what]) => what === 'approach')?.[0] ?? 0;
    const near = [...all, ...marks.map(([t, w]) => [t, 'PERSON', w])].filter(([t]) => t > at - 300 && t < at + 12000).sort((a, b) => a[0] - b[0]);
    console.log('TRACE ' + near.map(([t, ...rest]) => `${t - at} ${rest.join(' ')}`).join(' | '));
  };
}

export async function openDockPage(harness: Harness, path = 'input.html') {
  await trace(harness);
  const opened = await openPage(harness, `Dock click ${++pages}`, `${harness.urls.main}/${path}`);
  await focusWindow(harness, opened.windowId);
  const dock = dockOn(opened.page);
  const point = async (label: string) => dock.center(await dock.button(label));
  await dock.button('Take over');
  return { ...opened, dock, point, control: async () => (await opened.readSpace())?.control };
}

type Opened = Awaited<ReturnType<typeof openDockPage>>;

export const slowly = (value = text) => ({ target: '#editor', text: value, slowly: true, clear: true });
export const typed = ({ page }: Opened) => page.evaluate<number>('observed.keys.length');
export const typing = (opened: Opened) => waitFor(() => typed(opened), (count) => count > 6, 'The Agent should be typing');
export const editor = ({ page }: Opened) => page.evaluate<string>("document.querySelector('#editor').value");

/** The click has come in the middle of the text: a Dock is easy to click when the Agent has finished. */
export async function pausedWhileTyping(opened: Opened, value: string, message: string) {
  await waitFor(opened.control, (control) => control === 'AGENT_PAUSED', message);
  assert.ok(await typed(opened) < value.length * 2, `${message}: the Agent should still have keys to type`);
}

/** The Person's Resume lets the Agent finish what it was typing. */
export async function finishes(opened: Opened, action: Promise<unknown>, value: string) {
  await opened.page.clickOnce(await opened.point('Resume'));
  assert.equal(toolResult<{ value: string }>(await action).value, value);
  assert.equal(await opened.control(), 'AGENT_CONTROL');
}

/** Repeats one tool until the Person's control ends it. */
export function keepDoing({ call }: Opened, tool: string, args: (round: number) => Record<string, unknown>) {
  let stopped = false;
  const errors: string[] = [];
  let running = true;
  const loop = (async () => {
    for (let round = 0; !stopped && round < 200; round++) {
      const result = await call(tool, args(round));
      if (typeof result === 'string' && /^[A-Z_]+: /.test(result)) { errors.push(result); break; }
    }
    running = false;
  })();
  return { errors, get running() { return running; }, async stop() {
    stopped = true;
    const slow = setTimeout(async () => { console.log('STUCK after stop'); await (globalThis as any).dumpTrace?.(); }, 15_000);
    await loop.finally(() => clearTimeout(slow));
  } };
}

/** Counts how often the worker closes Chrome's native gate. It stays open while a Person's mouse is on the Dock. */
export async function countClosings(harness: Harness) {
  const worker = await extensionWorker(harness);
  await worker.evaluate(`{
    globalThis.closings = 0;
    const send = chrome.debugger.sendCommand.bind(chrome.debugger);
    chrome.debugger.sendCommand = (target, method, params) => {
      if (method === 'Input.setIgnoreInputEvents' && params.ignore) globalThis.closings++;
      return send(target, method, params);
    };
  }`);
  return () => worker.evaluate<number>('{ const count = closings; closings = 0; count; }');
}

/** Tests that need nothing of a new browser share one. Each opens a page of its own. */
export function testsInOneBrowser(name: string, tests: readonly (readonly [name: string, run: (harness: Harness) => Promise<void>])[]) {
  test(name, (t) => withHarness({}, async (harness) => {
    let failure: unknown;
    for (const [title, run] of tests) {
      await t.test(title, async () => {
        try { await run(harness); } catch (error) { failure ??= error; throw error; }
      });
    }
    // The harness keeps its logs only when it hears of a failure.
    if (failure) throw failure;
  }));
}
