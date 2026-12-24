import { test } from 'node:test';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { openBrokerPage, openPage } from './g2-tools.ts';
import { extensionWorker, focusWindow } from './g3-tools.ts';
import { withHarness } from './harness.ts';
import { dockOn } from './person.ts';

const say = (what: string, value: unknown) => console.log(`DIAG ${what}: ${typeof value === 'string' ? value : JSON.stringify(value)}`);
const run = (command: string, args: string[]) => {
  try { return execFileSync(command, args, { encoding: 'utf8', timeout: 20_000, maxBuffer: 1 << 26 }); }
  catch (error) { return `failed: ${String((error as Error).message).slice(0, 300)}`; }
};
const text = 'abcdefghijklmnopqrstuvwxyz'.repeat(3);

const workerSetup = `
globalThis.stats = {};
const note = (name, ms) => { const s = stats[name] ??= { n: 0, ms: 0, max: 0 }; s.n++; s.ms += ms; s.max = Math.max(s.max, ms); };
const send = chrome.debugger.sendCommand.bind(chrome.debugger);
chrome.debugger.sendCommand = async (target, method, params) => {
  const from = performance.now();
  try { return await send(target, method, params); }
  finally { note(method + (method === 'Input.setIgnoreInputEvents' ? (params.ignore ? ' close' : ' open') : params?.type ? ' ' + params.type : ''), performance.now() - from); }
};
chrome.runtime.onConnect.addListener((port) => {
  const asked = new Map();
  const post = port.postMessage.bind(port);
  try {
    port.postMessage = (message) => { if (message.id) asked.set(message.id, [message.type + (message.paint ? ' paint' : ''), performance.now()]); post(message); };
  } catch (error) { globalThis.wrapError = String(error); }
  port.onMessage.addListener((message) => {
    const at = message.type === 'gate-reply' && asked.get(message.id);
    if (at) note('page ' + at[0], performance.now() - at[1]);
  });
});
globalThis.takeStats = () => { const all = Object.fromEntries(Object.entries(stats).map(([k, s]) => [k, s.n + 'x ' + (s.ms / s.n).toFixed(1) + ' max ' + s.max.toFixed(0)])); stats = {}; return all; };
`;

test('diag machine', async () => {
  say('uname', run('uname', ['-a']));
  say('load', run('uptime', []));
  if (process.platform === 'darwin') { say('cpu', run('sysctl', ['hw.ncpu', 'hw.memsize', 'machdep.cpu.brand_string'])); say('sip', run('csrutil', ['status'])); }
  let from = performance.now();
  for (let i = 0; i < 40; i++) await delay(25);
  say('node delay(25) mean', (performance.now() - from) / 40);
  const cwd = mkdtempSync('/tmp/bp-diag-');
  const child = spawn('sleep', ['30'], { detached: true, cwd, stdio: 'ignore', env: { ...process.env, MARK: `${cwd}/x` } });
  const other = spawn(process.execPath, ['-e', 'setTimeout(()=>{},30000)'], { detached: true, cwd, stdio: 'ignore', env: { ...process.env, MARK: `${cwd}/x` } });
  await delay(500);
  for (const { pid } of [child, other]) {
    say('ps -E has mark', run('ps', ['-E', '-ww', '-o', 'pid=,command=', '-p', String(pid)]).includes(`${cwd}/x`));
    from = performance.now();
    say('lsof cwd', run('lsof', ['-a', '-d', 'cwd', '-p', String(pid), '-Fpn']));
  }
  from = performance.now();
  const all = run('lsof', ['-a', '-d', 'cwd', '-u', String(process.getuid!()), '-Fpn']);
  say('lsof all', `${Math.round(performance.now() - from)} ms, found ${all.split(cwd).length - 1}`);
  from = performance.now();
  const every = run('ps', ['-A', '-E', '-ww', '-o', 'pid=,ppid=,pgid=,stat=,command=']);
  say('ps -AE', `${Math.round(performance.now() - from)} ms, found ${every.split(`${cwd}/x`).length - 1}`);
  child.kill(); other.kill();
});

for (const variant of ['plain', 'reduced-motion', 'extra-flags'] as const) {
  test(`diag typing ${variant}`, async () => {
    await withHarness({ workerSetup, ...(variant === 'extra-flags' ? { chromeArgs: ['--disable-gpu-vsync', '--disable-frame-rate-limit', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-features=CalculateNativeWinOcclusion,MacWebContentsOcclusion'] } : {}) }, async (harness) => {
      const opened = await openPage(harness, 'Diag', `${harness.urls.main}/input.html`);
      const { page, call } = opened;
      await focusWindow(harness, opened.windowId);
      const worker = await extensionWorker(harness);
      if (variant === 'reduced-motion') await page.command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      await dockOn(page).button('Take over');
      say(`${variant} wrap`, await worker.evaluate('globalThis.wrapError ?? "ok"'));
      say(`${variant} worker timer 25`, await worker.evaluate(`(async () => { const f = performance.now(); for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 25)); return (performance.now() - f) / 40; })()`));
      const frames = () => page.evaluate(`new Promise((done) => { const at = []; let from = performance.now(); (function step(t) { at.push(performance.now()); if (performance.now() - from < 1000) requestAnimationFrame(step); else done([at.length, document.visibilityState, document.hasFocus()]); })(); })`);
      say(`${variant} frames in 1 s idle`, await frames());
      for (let time = 0; time < 2; time++) {
        await worker.evaluate('takeStats()');
        await page.evaluate('observed.keys.length = 0');
        const from = performance.now();
        const action = call('type', { target: '#editor', text, slowly: true, clear: true });
        if (time) { await delay(1500); say(`${variant} frames in 1 s typing`, await frames()); say(`${variant} top`, run('ps', ['-A', '-r', '-o', 'pcpu=,comm=']).split('\n').slice(0, 9).join(' | ')); }
        const result = await action;
        const ms = performance.now() - from;
        say(`${variant} typed`, `${Math.round(ms)} ms, ${(ms / text.length).toFixed(1)} per key, ${JSON.stringify(result).slice(0, 80)}`);
        say(`${variant} stats`, await worker.evaluate('takeStats()'));
        const times = await page.evaluate<number[]>('observed.keys.filter(({ type }) => type === "keydown").map(({ time }) => time)');
        say(`${variant} key gaps`, times.slice(1).map((time, index) => Math.round(time - times[index])).join(' '));
      }
      const from = performance.now();
      for (let i = 0; i < 10; i++) await call('click', { target: '#agent' });
      say(`${variant} click`, (performance.now() - from) / 10);
      say(`${variant} click stats`, await worker.evaluate('takeStats()'));
      await dockOn(page).click('Take over');
      await delay(500);
      await page.evaluate("document.querySelector('#editor').focus()");
      const start = performance.now();
      for (let i = 0; i < 40; i++) await page.keys({ key: '7', code: 'Digit7', text: '7', windowsVirtualKeyCode: 55 });
      say(`${variant} Person key (Chrome alone)`, (performance.now() - start) / 40);
    });
  });
}

test('diag batch', async () => {
  await withHarness({ workerSetup }, async (harness) => {
    const { page, tabId, batch } = await openBrokerPage(harness, 'Diag', `${harness.urls.main}/input.html`);
    const worker = await extensionWorker(harness);
    await focusWindow(harness, await worker.evaluate<number>(`chrome.tabs.get(${tabId}).then(({ windowId }) => windowId)`));
    for (const frame of [false, true]) {
      if (frame) await page.evaluate(`{ const frame = document.createElement('iframe'); frame.style = 'position: fixed; left: 300px; top: 50px; width: 300px; height: 200px'; document.body.append(frame); }`);
      await delay(500);
      for (const moving of [false, true]) {
        for (let time = 0; time < 3; time++) {
          let done = false;
          await worker.evaluate('takeStats()');
          const from = performance.now();
          const action = batch(Array.from({ length: 30 }, (_, step) => (
            { method: 'Input.dispatchMouseEvent' as const, params: { type: 'mouseMoved', x: 2 + step % 2, y: 2 }, delayMs: 20 })), 20_000, 25_000).finally(() => { done = true; });
          let moves = 0;
          while (moving && !done) { void page.moveMouse({ x: 380 + moves++ % 20, y: 100 }); await delay(20); }
          const reply = await action;
          say(`batch frame=${frame} moving=${moving}`, `${Math.round(performance.now() - from)} ms ${JSON.stringify(reply).slice(0, 120)}`);
          say('batch stats', await worker.evaluate('takeStats()'));
        }
      }
    }
  });
});
