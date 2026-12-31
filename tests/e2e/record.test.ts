// Closed-shadow hooks: dock, agent-field (dots), edge-light, agent-cursor, recording-mark (REC).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { ffmpegExportTest, ffmpegSkipReason } from '../../scripts/g4-files.ts';
import { expectToolError, toolResult, waitFor } from './g1-tools.ts';
import { center } from './g2-tools.ts';
import { inspectOverlay, overlayHook } from './g3-tools.ts';
import { changeFrame, openG4Page, overlayVisible, timeline } from './g4-tools.ts';
import { withHarness } from './harness.ts';
import { dockOn } from './person.ts';

test('records frames with the Shield active, reveals the Dock on movement and hand-off, and exports HTML', { timeout: 60_000 }, async () => {
  await withHarness({}, async (harness) => {
    const tab = await openG4Page(harness, 'Shipping recording', `${harness.urls.main}/input.html`);
    const { page, record, report, spaceId } = tab;
    const badge = () => harness.person.extension.evaluate<string>('chrome.action.getBadgeText({})');
    const visible = (name: string) => overlayVisible(page, name);
    const effects = ['dock', 'agent-field', 'edge-light'];

    const { recording } = await record.start({ live: false });
    for (const name of effects) {
      assert.ok(await overlayHook(page, name), `Expected the stable hook for ${name}`);
      await waitFor(() => visible(name), (value) => !value, `Hide ${name} during recording`);
    }
    await waitFor(badge, (text) => text === 'REC', 'Set the recording badge');
    const [red, green, blue] = await harness.person.extension.evaluate<number[]>('chrome.action.getBadgeBackgroundColor({})');
    assert.ok(red > green + 70 && red > blue + 70, 'The REC badge should be red');
    const beforeClick = await page.evaluate('observed.mouse.length');
    await page.click(await center(page, '#human'));
    assert.equal(await page.evaluate('observed.mouse.length'), beforeClick, 'The Shield should block Person input');

    await page.command('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 350, y: 250 });
    const mark = await waitFor(() => overlayHook(page, 'recording-mark'), Boolean, 'Movement should reveal the REC mark');
    assert.ok(mark);
    assert.equal(await inspectOverlay<string>(page, mark.nodeId, 'function () { return this.textContent.trim(); }'), 'REC');
    assert.equal(await visible('dock'), true);
    await waitFor(() => visible('dock'), (value) => !value, 'Hide the Dock again when the Person stops moving');

    await report.start('Shipping evidence');
    await report.step('Select the shipping option');
    await tab.action('click', { target: '#agent' });
    await tab.action('scroll', { dy: 1 });
    await page.evaluate(`Promise.all(Array.from({length: 9}, (_, i) => fetch('/order-api?caption=' + i).then(r => r.text())))`);
    const { report: draft } = await report.get();
    const highlighted = draft.steps[0].requests.find(({ url }) => url.endsWith('caption=8'));
    assert.ok(highlighted);
    await report.note({ requestId: highlighted.requestId, purpose: 'Key shipping request' });
    assert.ok(await overlayHook(page, 'agent-cursor'));
    assert.equal(await visible('agent-cursor'), false, 'Clean recording hides the real cursor');
    const status = await changeFrame(tab);
    assert.equal(status.recording, recording);
    assert.ok(status.active && status.frames > 0 && status.bytes > 0);
    toolResult(await harness.callTool(0, 'space_handoff', { spaceId, reason: 'Confirm the shipping address' }));
    await dockOn(page).button('Give back');
    await waitFor(() => visible('dock'), Boolean, 'Hand-off reveals the Dock');
    await waitFor(badge, (text) => text === '!', 'Hand-off takes precedence over REC');
    assert.equal((await record.status()).active, true);

    await dockOn(page).click('Give back');
    await waitFor(badge, (text) => text === 'REC', 'Give back restores the REC badge');
    assert.equal((await record.stop()).recording, recording);
    assert.equal((await record.status()).active, false);
    await waitFor(badge, (text) => text === '1', 'Stop restores the driving count');
    for (const name of effects) await waitFor(() => visible(name), Boolean, `Restore ${name}`);

    const data = await timeline(harness, recording);
    assert.deepEqual(data.actions.filter(({ op }) => op === 'scroll' || op === 'hover').map(({ op }) => op), ['scroll']);
    assert.ok(data.actions.some(({ op, point }) => op === 'click' && Number.isFinite(point?.x) && Number.isFinite(point?.y)));
    assert.ok(data.steps.some(({ title }) => title === 'Select the shipping option'));
    const { path } = await record.export(recording);
    assert.match(path, /\/recording\.html$/);
    const html = await readFile(path, 'utf8');
    assert.match(html, /data:image\/jpeg;base64,/);
    const player = await harness.person.open(pathToFileURL(path).href);
    const text = await player.evaluate<string>('document.body.innerText');
    assert.match(text, /Select the shipping option/);
    assert.match(text, /skip idle time/i);
    assert.match(text, /save.*WebM/i);
    assert.equal(await player.evaluate("Boolean(document.querySelector('input[type=range]'))"), true);
    await player.evaluate("document.querySelector('#steps button').click()");
    const requests = await player.evaluate<string[]>(
      "Array.from(document.querySelectorAll('#step-requests li'), row => row.textContent).filter(text => text.includes('caption='))",
    );
    assert.equal(requests.length, 9);
    assert.match(requests[0], /caption=8.*Key shipping request/);

    await player.command('Emulation.setDeviceMetricsOverride', {
      width: 320, height: 760, deviceScaleFactor: 1, mobile: false,
    });
    const tabKey = { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 };
    await player.keys(tabKey);
    assert.deepEqual(await player.evaluate(`(() => {
      const scrubber = document.querySelector('#position');
      const { outlineStyle, outlineWidth, outlineColor } = getComputedStyle(scrubber);
      return [document.activeElement === scrubber, scrubber.matches(':focus-visible'), outlineStyle, outlineWidth,
        outlineColor === getComputedStyle(document.querySelector('#marks span')).backgroundColor];
    })()`), [true, true, 'solid', '2px', true], 'Tab should visibly focus the scrubber');
    await player.keys(tabKey);
    for (const [theme, background, textColor, accent] of [
      ['light', 'rgb(246, 247, 243)', 'rgb(32, 39, 34)', 'rgb(33, 99, 91)'],
      ['dark', 'rgb(16, 20, 21)', 'rgb(221, 227, 223)', 'rgb(155, 198, 185)'],
    ]) {
      await player.command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
      assert.deepEqual(await player.evaluate(`(() => {
        const style = (selector) => getComputedStyle(document.querySelector(selector));
        const root = style('html');
        const play = style('#play');
        return {
          background: root.backgroundColor, textColor: root.color, video: style('#video').backgroundColor,
          play: [play.backgroundColor, play.borderTopWidth, play.borderTopLeftRadius, play.fontSize],
          mark: style('#marks span').backgroundColor,
          current: style('[aria-current="step"]').borderLeftColor,
          focus: [document.activeElement.id, document.querySelector('#play').matches(':focus-visible'),
            play.outlineStyle, play.outlineWidth, play.outlineColor],
          fits: document.documentElement.scrollWidth === document.documentElement.clientWidth,
        };
      })()`), {
        background, textColor, video: 'rgb(12, 13, 14)',
        play: [textColor, '1px', '6px', '13px'], mark: accent, current: accent,
        focus: ['play', true, 'solid', '2px', accent], fits: true,
      }, `The player should use the flat ${theme} theme at 320px`);
    }

    await player.command('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }] });
    const currentStep = '[aria-current="step"]';
    const stepStyle = () => player.evaluate<{ hovered: boolean; colors: string[] }>(`(() => {
      const step = document.querySelector('${currentStep}');
      const { backgroundColor, color } = getComputedStyle(step);
      return { hovered: step.matches(':hover'), colors: [backgroundColor, color] };
    })()`);
    await player.moveMouse({ x: 0, y: 0 });
    const resting = await stepStyle();
    assert.equal(resting.hovered, false);
    await player.moveMouse(await center(player, currentStep));
    assert.deepEqual(await stepStyle(), { hovered: true, colors: resting.colors },
      'Hovering the current step should preserve its forced-colors pair');
  });
});

test(ffmpegExportTest, { timeout: 120_000 }, async (t) => {
  await withHarness({}, async (harness) => {
    const tab = await openG4Page(harness, 'Video export', `${harness.urls.main}/small-viewport.html`);
    const { recording } = await tab.record.start();
    await changeFrame(tab);
    await changeFrame(tab);
    await tab.record.stop();
    if ((spawnSync('ffmpeg', ['-version']).error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
      expectToolError(await tab.call('record', { action: 'export', recording, format: 'mp4' }), 'FFMPEG_MISSING');
      t.skip(ffmpegSkipReason);
      return;
    }
    for (const format of ['mp4', 'gif'] as const) {
      const { path } = await tab.record.export(recording, format);
      assert.ok(path.endsWith(`.${format}`));
      const decode = spawnSync('ffmpeg', ['-v', 'error', '-xerror', '-i', path, '-f', 'null', '-'], { encoding: 'utf8' });
      assert.ifError(decode.error);
      assert.equal(decode.status, 0, decode.stderr);
    }
  });
});
