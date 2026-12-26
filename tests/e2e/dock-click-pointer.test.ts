import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { buildDragPaths } from '../../shared/drag-paths.ts';
import { away, countClosings, keepDoing, openDockPage, testsInOneBrowser } from './dock-tools.ts';
import { expectToolError, toolResult, waitFor } from './g1-tools.ts';
import { brokerError, brokerResult, center, openBrokerPage } from './g2-tools.ts';
import { extensionWorker, focusWindow } from './g3-tools.ts';
import { withHarness } from './harness.ts';
import { dockOn } from './person.ts';

testsInOneBrowser('one click works on the Dock while the Agent uses its pointer', ([
  ['clicks', 'input.html', 'click', () => ({ target: '#agent' })],
  ['clicks like a hand', 'input.html', 'click', (round: number) => ({ target: round % 2 ? '#agent' : '#editor', humanlike: true })],
  ['drags', 'drag.html', 'drag', () => ({ from: '#pointer', to: '#drop' })],
  ['drags in a frame', 'drag.html?child=1', 'drag', () => ({ from: '#same-pointer', to: '#same-drop' })],
  ['scrolls', 'input.html', 'scroll', (round: number) => ({ dy: round % 2 ? -400 : 400 })],
] as const).map(([name, path, tool, args]) => [`one click works on the Dock while the Agent ${name}`, async (harness) => {
  const opened = await openDockPage(harness, path);
  const { page, point, control } = opened;
  if (tool === 'scroll') await page.evaluate("document.body.style.height = '9000px'");
  for (let time = 0; time < 5; time++) {
    const work = keepDoing(opened, tool, args);
    await delay(400 + time * 70);
    assert.ok(work.running, 'The Agent should be busy');
    await page.clickOnce(await point('Pause'));
    await waitFor(control, (value) => value === 'AGENT_PAUSED', `Click ${time + 1}`);
    // The page is as the Agent left it: an action that ended leaves no button held.
    await page.clickOnce(await point('Resume'));
    await work.stop();
    assert.ok(work.errors.every((error) => /^INPUT_INTERRUPTED/.test(error)), work.errors.join());
    await page.moveMouse(away);
  }
}]));
