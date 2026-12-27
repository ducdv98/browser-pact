/**
 * Records the demo video: a scripted Agent and a scripted Person in Fernway Billing, in steps at fixed times. The pictures
 * are of the page alone, so no window, address, tab or folder of the machine can get into them.
 */
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { toolResult, waitFor } from './g1-tools.ts';
import { center, openPage } from './g2-tools.ts';
import { focusWindow, inspectOverlay, overlayNode } from './g3-tools.ts';
import type { Harness } from './g3-tools.ts';
import { dockOn } from './person.ts';

interface Step {
  /** Seconds from the start of the video. */
  at: number;
  /** Stays until the next caption. */
  caption?: string;
  run?(): Promise<unknown>;
}

export const videoSeconds = 40;
/** The page is laid out small and drawn large, so that its text can be read on a phone. */
const layout = { width: 960, height: 540, deviceScaleFactor: 4 / 3, mobile: false };
export const videoSize = { width: 1280, height: 720 };
/** The pointer rests on Take over. */
const posterAt = 12.6;

export function captionFile(steps: readonly Step[], end: number) {
  const time = (seconds: number) => new Date(seconds * 1000).toISOString().slice(14, 23);
  const cues = steps.filter(({ caption }) => caption);
  return ['WEBVTT', '', ...cues.flatMap(({ at, caption }, index) =>
    // On the left, to keep the Dock in view.
    [`${time(at)} --> ${time(cues[index + 1]?.at ?? end)} position:3% size:60% align:start`, caption, ''])].join('\n');
}

/** The input of ffmpeg's concat reader. Chrome sends a frame only when the page changes. */
export function frameList(frames: readonly { file: string; at: number }[], end: number) {
  const first = frames.findLastIndex(({ at }) => at <= 0);
  if (first < 0) throw new Error('There is no picture of the start');
  const shown = frames.slice(first).filter(({ at }) => at < end);
  const lines = shown.flatMap(({ file, at }, index) =>
    [`file '${file}'`, `duration ${((shown[index + 1]?.at ?? end) - Math.max(at, 0)).toFixed(4)}`]);
  return ['ffconcat version 1.0', ...lines, `file '${shown.at(-1)!.file}'`, ''].join('\n');
}

/** Starts each step at its time. A step that starts too late would make the video differ from the others. */
export async function keepPace(steps: readonly Step[], { now, wait, end, tolerance = 0.5 }: {
  now(): number; wait(seconds: number): Promise<unknown>; end: number; tolerance?: number;
}) {
  for (const { at, run } of steps) {
    if (now() < at) await wait(at - now());
    const late = now() - at;
    if (late > tolerance) throw new Error(`The step at ${at} s started ${late.toFixed(1)} s late. Close other programs and try again.`);
    await run?.();
  }
  await wait(Math.max(0, end - now()));
}

type Page = Awaited<ReturnType<typeof openPage>>;

/** The Person's mouse pointer, which Chrome does not draw into the pictures. It is in the overlay, to be above the Dock. */
function personPointer({ page }: Page) {
  const inOverlay = async (code: string) => {
    const { nodeId } = await overlayNode(page, 'dock');
    await inspectOverlay(page, nodeId, `function () { const root = this.getRootNode(); ${code} }`);
  };
  return {
    show: () => inOverlay(`
      const pointer = document.createElement('div');
      pointer.id = 'demo-person';
      pointer.style.cssText = 'position:fixed;left:0;top:0;pointer-events:none;transform:translate(480px,300px);transition:transform 1.1s ease-in-out';
      const arrow = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      arrow.setAttribute('width', '22');
      arrow.setAttribute('height', '28');
      arrow.style.display = 'block';
      const shape = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      shape.setAttribute('d', 'M1 1v21l5-5 4 9 4-2-4-8h8z');
      shape.setAttribute('fill', '#111');
      shape.setAttribute('stroke', '#fff');
      shape.setAttribute('stroke-width', '1.5');
      arrow.append(shape);
      const label = document.createElement('div');
      label.textContent = 'You';
      label.style.cssText = 'position:absolute;left:8px;bottom:100%;padding:1px 8px;border-radius:4px;background:#111;color:#fff;font:600 13px system-ui,sans-serif;transition:opacity .3s .7s';
      pointer.append(arrow, label);
      root.append(pointer);`),
    /** The name of the pointer fades on the way to a button, and the tip is a little low, so that the button can be read. */
    async moveTo({ x, y }: { x: number; y: number }, named = true) {
      await inOverlay(`const pointer = root.getElementById('demo-person');
        pointer.style.transform = 'translate(${x}px, ${y + 7}px)';
        pointer.lastChild.style.opacity = '${named ? 1 : 0}';`);
      await delay(1_200);
    },
    hide: () => inOverlay(`root.getElementById('demo-person').remove();`),
  };
}

export function demoSteps({ demo, handOff }: { demo: Page; handOff(): Promise<unknown> }): Step[] {
  const agent = async (tool: string, args: Record<string, unknown>) => { toolResult(await demo.call(tool, args)); };
  const dock = dockOn(demo.page);
  const pointer = personPointer(demo);
  const pointAt = async (label: string) => pointer.moveTo(await dock.center(await dock.button(label)), false);
  const quantity = '[name="seats"]';
  const discount = '#discount';
  const reference = '[name="reference"]';
  const waitForValue = (selector: string, expected: string) =>
    waitFor(() => demo.page.evaluate(`document.querySelector(${JSON.stringify(selector)}).value`),
      (value) => value === expected, `The field should contain ${expected}`);
  const waitForText = (selector: string, expected: string) =>
    waitFor(() => demo.page.evaluate(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      return element?.checkVisibility() ? element.textContent.trim() : null;
    })()`), (value) => value === expected, `The page should show ${expected}`);
  return [
    { at: 0, caption: 'An Agent works in a window of its own. The red edge means that the Agent drives.' },
    { at: 2, run: () => agent('click', { target: 'nav a[href="/customers"]', label: 'Opening Customers', waitForText: 'Billing contact' }) },
    { at: 5, run: () => agent('click', { target: 'text="Morrowvale Labs"', label: 'Opening Morrowvale Labs', waitForText: 'Billing history' }) },
    { at: 8, run: () => agent('click', { target: 'text="New invoice"', label: 'Starting an invoice', waitForText: 'Line items' }) },
    { at: 10, caption: 'Need to change the seat count? Press Take over.', run: () => pointer.show() },
    { at: 11, run: () => pointAt('Take over') },
    { at: 12.7, run: async () => {
      await dock.click('Take over');
      await dock.button('Give back');
    } },
    { at: 13.5, caption: 'The red edge is gone: the Agent has stopped, and the page is yours.' },
    { at: 14.5, run: async () => pointer.moveTo(await center(demo.page, quantity)) },
    { at: 16, run: async () => {
      await demo.page.click(await center(demo.page, quantity));
      await demo.page.evaluate(`document.querySelector('${quantity}').select()`);
      await delay(400);
      await demo.page.keys({ key: '2', code: 'Digit2', text: '2', windowsVirtualKeyCode: 50 },
        { key: '4', code: 'Digit4', text: '4', windowsVirtualKeyCode: 52 }, { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
      await waitForValue(quantity, '24');
      await waitForText('#total', '$1,392.00');
    } },
    { at: 18.5, caption: 'Press Give back, and the Agent goes on from where you left the page.', run: () => pointAt('Give back') },
    { at: 20.2, run: async () => {
      await dock.click('Give back');
      await dock.button('Take over');
    } },
    { at: 20.9, run: () => pointer.hide() },
    { at: 22, run: async () => {
      await agent('type', { target: discount, label: 'Typing the discount code', text: 'GROWTH10', slowly: true });
      await waitForValue(discount, 'GROWTH10');
    } },
    { at: 24.5, run: async () => {
      await agent('click', { target: '#apply', label: 'Applying the discount', waitForText: 'GROWTH10 applied' });
      await waitForText('#total', '$1,252.80');
    } },
    { at: 27, run: async () => {
      await agent('select', { target: '[name="terms"]', label: 'Setting payment terms', values: '30' });
      await waitForText('#due-date', 'Dec 31, 2026');
    } },
    { at: 29.5, run: async () => {
      await agent('type', { target: reference, label: 'Adding the PO number', text: 'PO-3816', slowly: true });
      await waitForValue(reference, 'PO-3816');
    } },
    { at: 32.5, run: async () => {
      await agent('click', { target: '#open-preview', label: 'Previewing the invoice', waitForText: 'Review invoice' });
      await waitForText('#preview-reference', 'PO-3816');
      await waitForText('#preview-total', '$1,252.80');
    } },
    { at: 35, caption: 'The Agent hands off so you can check and send the invoice.', run: async () => {
      await handOff();
      await waitFor(() => dock.find((node) => node.nodeValue === 'Your turn'), Boolean, 'The Dock should show the handoff');
    } },
    { at: 35.6, run: () => pointer.show() },
    { at: 36, run: async () => pointer.moveTo(await center(demo.page, '#send')) },
    { at: 37.5, run: async () => {
      await demo.page.click(await center(demo.page, '#send'));
      await waitForText('#delivery-heading', 'Invoice sent');
    } },
  ];
}

function ffmpeg(directory: string, args: string[]) {
  const { status, error, stderr } = spawnSync('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', ...args], {
    cwd: directory, encoding: 'utf8',
  });
  if (error || status !== 0) throw new Error(`ffmpeg failed: ${error?.message ?? stderr.trim()}`);
}

export const ffmpegMissing = () => (spawnSync('ffmpeg', ['-version']).error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';

/** Writes demo.mp4, its poster demo.jpg and its captions demo.vtt to a folder. */
export async function recordDemo(harness: Harness, appUrl: string, output: string, tolerance?: number) {
  const folder = resolve(output);
  const pictures = await mkdtemp(join(tmpdir(), 'bp-demo-'));
  try {
    const demo = await openPage(harness, 'Fernway Billing', `${appUrl}/`);
    const { page, spaceId, windowId } = demo;
    await page.command('Emulation.setDeviceMetricsOverride', layout);
    await page.command('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: 'light' }, { name: 'prefers-reduced-motion', value: 'no-preference' }],
    });
    await focusWindow(harness, windowId);
    await dockOn(page).button('Take over');

    const frames: { file: string; time: number }[] = [];
    const writes: Promise<void>[] = [];
    let failure: unknown;
    harness.browser.onEvent = ({ method, params, sessionId }) => {
      if (method !== 'Page.screencastFrame') return;
      const frame = params as { data: string; sessionId: number; metadata: { timestamp: number } };
      const file = `${frames.length}.jpg`;
      frames.push({ file, time: frame.metadata.timestamp });
      writes.push(writeFile(join(pictures, file), frame.data, 'base64').catch((error: unknown) => { failure ??= error; }));
      void harness.browser.send('Page.screencastFrameAck', { sessionId: frame.sessionId }, sessionId).catch(() => undefined);
    };
    let start: number;
    let steps: Step[];
    try {
      await page.command('Page.startScreencast', { format: 'jpeg', quality: 95, maxWidth: videoSize.width, maxHeight: videoSize.height });
      await waitFor(async () => frames.length, Boolean, 'Chrome should send pictures of the page');
      steps = demoSteps({
        demo, handOff: async () => toolResult(await harness.callTool(0, 'space_handoff', { spaceId, reason: 'Review and send the invoice' })),
      });
      const begun = start = Date.now() / 1000;
      await keepPace(steps, {
        now: () => Date.now() / 1000 - begun, wait: (seconds) => delay(seconds * 1000), end: videoSeconds, tolerance,
      });
    } finally {
      harness.browser.onEvent = undefined;
      await page.command('Page.stopScreencast').catch(() => undefined);
      await Promise.all(writes);
    }
    if (failure) throw failure;

    await writeFile(join(pictures, 'frames.txt'), frameList(frames.map(({ file, time }) => ({ file, at: time - start })), videoSeconds));
    await mkdir(folder, { recursive: true });
    const { width, height } = videoSize;
    ffmpeg(pictures, [
      '-f', 'concat', '-i', 'frames.txt', '-an', '-t', String(videoSeconds),
      '-vf', `scale=${width}:${height}:out_range=tv,setsar=1,fps=25,format=yuv420p`,
      '-c:v', 'libx264', '-preset', 'veryslow', '-crf', '28', '-movflags', '+faststart',
      '-map_metadata', '-1', '-fflags', '+bitexact', '-flags:v', '+bitexact', join(folder, 'demo.mp4'),
    ]);
    const poster = frames.findLast(({ time }) => time - start <= posterAt)!.file;
    ffmpeg(pictures, ['-i', poster, '-vf', `scale=${width}:${height}`, '-frames:v', '1', '-update', '1', '-q:v', '4',
      '-map_metadata', '-1', '-fflags', '+bitexact', '-flags:v', '+bitexact', join(folder, 'demo.jpg')]);
    await writeFile(join(folder, 'demo.vtt'), captionFile(steps, videoSeconds));
    return { frames: frames.length };
  } finally {
    await rm(pictures, { recursive: true, force: true });
  }
}
