import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createSpace, toolResult, waitFor } from './g1-tools.ts';
import { imageBlock, imagePixels } from './g2-tools.ts';
import { gnomeSessionProblem, lendSetting } from './gnome-setting.ts';
import { withManualHarness } from './manual-script.ts';
import type { ManualScript } from './manual-script.ts';

const typed = 'Typed by the Agent';

export default {
  item: 'gnome-session',
  title: 'Focus guard in a GNOME Wayland session',
  problem: gnomeSessionProblem,
  points: {
    'Space opens behind': 'Go to your text editor, make its window as large as the screen, and keep typing for about 20 seconds. A Space opens every '
      + 'few seconds and closes again. Every letter arrives in your editor, and no window comes in front of it. GNOME may show a message that a window is ready.',
    'Agent works behind': 'Go back to your editor and type for another 20 seconds. Now the Agent also clicks and types in each Space, behind your window. '
      + 'Again every letter arrives in your editor, nothing of what the Agent types appears there, and no window comes in front of it.',
    'Setting comes back': 'While those Spaces opened, the setting was strict for a moment and then yours again, and no Space window had the focus.',
    'Agent in a covered Space': 'In each covered Space the Agent clicked a button, typed in a field and took a picture that shows the page.',
    'Broker killed': 'The Broker is killed while the setting is strict. The next Broker brings your value back, and a Space can open again.',
    'Guard off': 'With gnomeFocusGuard false in our settings, a Space opens and the Broker never calls gsettings.',
  },
  async run(operator) {
    const setting = lendSetting();
    const { original } = setting;
    const normal = original === "'strict'" ? "'smart'" : original;
    try {
      operator.print([
        '',
        `This script changes a setting of your desktop: focus-new-windows, now ${original}. While a Space opens it is 'strict' for about a second.`,
        ...normal === original ? [] : [`Yours is already 'strict', which leaves the guard nothing to do. So it is ${normal} during this script.`],
        'It is put back at the end, also after Ctrl+C or when this script is killed. Only if the computer stops, or the system kills the whole terminal, do it by hand:',
        '',
        `  ${setting.byHand}`,
        '',
        'The browser is a new one with an empty profile. Yours is not used, but let no Agent work in it during this script.',
        'Do not change the setting yourself, and do not type in the window of the new browser.',
        'Open a text editor now, next to this terminal, with an empty document. The new browser opens after you press Enter.',
      ].join('\n'));
      await operator.proceed();
      if (normal !== original) setting.useSmart();
      // The harness passes the session on to the Broker only for this platform.
      const platform = process.env.E2E_OZONE_PLATFORM;
      process.env.E2E_OZONE_PLATFORM = 'wayland';
      try {
        await withManualHarness(operator, {}, (harness) => scenes(operator, harness, setting, normal));
      } finally {
        if (platform === undefined) delete process.env.E2E_OZONE_PLATFORM;
        else process.env.E2E_OZONE_PLATFORM = platform;
      }
    } finally {
      await setting.giveBack();
      operator.print(`\nYour setting is ${original}, as before.`);
    }
  },
} satisfies ManualScript;

async function scenes(
  operator: Parameters<ManualScript['run']>[0],
  harness: Parameters<Parameters<typeof withManualHarness>[2]>[0],
  setting: ReturnType<typeof lendSetting>, normal: string,
) {
  const url = `${harness.urls.main}/input.html`;
  const strictCalls = () => setting.calls().filter((call) => /^set .* strict$/.test(call)).length;
  const isNormal = () => waitFor(async () => setting.read(), (value) => value === normal, 'The setting should be as before');
  let opened = 0;
  let worked = 0;
  const focusTaken: string[] = [];
  const workProblems: string[] = [];

  async function withSpace(use?: (space: Awaited<ReturnType<typeof createSpace>>) => Promise<void>) {
    const name = `Space ${++opened}`;
    const space = await createSpace(harness, 0, name, url);
    // The window manager gives the focus after the window has opened.
    await delay(1_000);
    const look = async (after: string) => {
      if ((await harness.person.window(space.windowId)).focused) focusTaken.push(`${name} ${after}`);
    };
    await look('after it opened');
    if (use) {
      await use(space);
      await look('after the Agent worked');
    }
    toolResult(await harness.callTool(0, 'spaces_close', { spaceId: space.spaceId }));
  }

  async function work({ tabId }: { tabId: number }) {
    const call = (tool: string, args: object) => harness.callTool(0, `browser_${tool}`, { tabId, ...args });
    try {
      toolResult(await call('click', { target: '#agent', button: 'left', clickCount: 1 }));
      toolResult(await call('type', { target: '#editor', text: typed }));
      const page = await call('evaluate', { expression: '[document.querySelector("#status").value, document.querySelector("#editor").value]' });
      if (JSON.stringify(page) !== JSON.stringify(['Agent target clicked', typed])) throw new Error(`The page has ${JSON.stringify(page)}`);
      const { bytes, mimeType } = imageBlock(await harness.callToolReply(0, 'browser_screenshot', { tabId, format: 'png' }));
      const points = Array.from({ length: 400 }, (_, index): [number, number] => [10 + index % 40 * 4, 10 + Math.floor(index / 40) * 5]);
      const colours = new Set((await imagePixels(harness, bytes, mimeType, points)).map(String));
      if (colours.size < 2) throw new Error('The picture is empty');
      worked++;
    } catch (error) {
      workProblems.push(error instanceof Error ? error.message : String(error));
    }
  }

  /** A check that breaks is a failed point, so that the other points still get a verdict. */
  async function measure(point: string, run: () => Promise<{ passed: boolean; seen: string }>) {
    const { passed, seen } = await run().catch((error: Error) => ({ passed: false, seen: error.message }));
    operator.measured(point, passed, seen);
  }

  async function watched(point: string, count: () => number, scene: () => Promise<void>) {
    const before = count();
    let verdict = await operator.check(point, scene);
    // One bad Space is enough for a no, but not for a yes.
    while (verdict === 'pass' && count() - before < 2) {
      operator.print('\nThat was too soon: fewer than two Spaces opened while you typed. Once more, please.');
      verdict = await operator.check(point, scene);
    }
  }

  await watched('Space opens behind', () => opened, () => withSpace());
  await watched('Agent works behind', () => worked + workProblems.length, () => withSpace(work));

  operator.print('\nThe rest needs only the script, about 20 seconds.');
  await measure('Setting comes back', async () => {
    const strict = strictCalls();
    const value = await isNormal();
    return {
      passed: strict > 0 && !focusTaken.length,
      seen: `${opened} Spaces opened, set to 'strict' ${strict} times, now ${value}; had the focus: ${focusTaken.join(', ') || 'none'}`,
    };
  });
  await measure('Agent in a covered Space', async () => ({
    passed: worked > 0 && !workProblems.length,
    seen: `the work was done in ${worked} Spaces${workProblems.length ? `; ${[...new Set(workProblems)].join('; ')}` : ''}`,
  }));
  await measure('Broker killed', async () => {
    const pidFile = join(harness.directory, 'broker.pid');
    /** The file is empty for a moment when a Broker starts. */
    const brokerPid = () => waitFor(async () => Number(await readFile(pidFile, 'utf8')), (pid) => pid > 1, 'The Broker should have a process id');
    const pid = await brokerPid();
    const before = strictCalls();
    // The Broker may take the answer with it.
    const opening = harness.callTool(0, 'spaces_create', { name: 'Killed', url }).catch(() => undefined);
    const deadline = Date.now() + 10_000;
    while (strictCalls() === before) {
      if (Date.now() > deadline) throw new Error('The setting never became strict');
      await delay(5);
    }
    process.kill(pid, 'SIGKILL');
    const left = setting.read();
    await opening;
    for (let attempt = 0; await brokerPid() === pid; attempt++) {
      if (attempt === 300) throw new Error('No new Broker started within 30 seconds');
      await delay(100);
    }
    const value = await isNormal();
    let again: unknown;
    for (let attempt = 0; attempt < 20 && typeof again !== 'object'; attempt++) {
      again = await harness.callTool(0, 'spaces_create', { name: 'After the kill', url });
      if (typeof again !== 'object') await delay(500);
    }
    toolResult(again);
    await delay(1_000);
    await isNormal();
    return { passed: left === "'strict'", seen: `${left} when the Broker was killed, ${value} with the next one` };
  });
  await measure('Guard off', async () => {
    await writeFile(join(harness.directory, 'browser-pact-home/settings.json'), '{"gnomeFocusGuard":false}\n', { mode: 0o600 });
    await isNormal();
    const before = setting.calls().length;
    await harness.restartBrowser();
    let space: unknown;
    for (let attempt = 0; attempt < 20 && typeof space !== 'object'; attempt++) {
      space = await harness.callTool(0, 'spaces_create', { name: 'Guard off', url });
      if (typeof space !== 'object') await delay(500);
    }
    toolResult(space);
    // Longer than a lease and its restore.
    await delay(2_000);
    const calls = setting.calls().length - before;
    const value = setting.read();
    return { passed: calls === 0 && value === normal, seen: `${calls} calls of gsettings, the setting is ${value}` };
  });
}
