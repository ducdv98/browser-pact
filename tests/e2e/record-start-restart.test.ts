// Closed-shadow hooks: agent-field (dots), edge-light and recording-mark (REC).
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { expectToolError, toolResult, waitFor } from './g1-tools.ts';
import { extensionWorker } from './g3-tools.ts';
import { changeFrame, navigate, openG4Page, overlayVisible, stateFolder, timeline } from './g4-tools.ts';
import { withHarness } from './harness.ts';
import { dockOn } from './person.ts';

test('a paused start leaves REC hidden and Stop cancels it before Resume', { timeout: 45_000 }, async () => {
  await withHarness({}, async (harness) => {
    const tab = await openG4Page(harness, 'Stop pending recording', `${harness.urls.main}/input.html`);
    const dock = dockOn(tab.page);
    await dock.click('Pause');
    await waitFor(tab.readSpace, (space) => space?.control === 'AGENT_PAUSED', 'Pause the Space');
    const recordings = join(stateFolder(harness), 'recordings');
    await mkdir(recordings, { recursive: true, mode: 0o700 });
    const pending = tab.call('record', { action: 'start' });
    void pending.catch(() => undefined);
    await waitFor(() => readdir(recordings), (entries) => entries.length > 0, 'The recording start is pending');
    assert.equal((await tab.record.status()).active, false);
    assert.equal(await overlayVisible(tab.page, 'recording-mark'), false);
    assert.notEqual(await harness.person.extension.evaluate('chrome.action.getBadgeText({})'), 'REC');
    assert.deepEqual(toolResult(await tab.call('record', { action: 'stop' })), { stopped: true });
    expectToolError(await pending, 'STOPPED');
    await dock.click('Resume');
    await waitFor(tab.readSpace, (space) => space?.control === 'AGENT_CONTROL', 'Resume the Space');
    assert.deepEqual(await readdir(recordings), []);
    const { recording } = await tab.record.start();
    await changeFrame(tab);
    assert.equal((await tab.record.stop()).recording, recording);
  });
});

test('stops and starts again on the same tab, after navigation and after debugger re-attach', { timeout: 60_000 }, async () => {
  await withHarness({}, async (harness) => {
    const tab = await openG4Page(harness, 'Repeated recordings', `${harness.urls.main}/input.html`);
    const recordings = new Set<string>();
    const cycle = async () => {
      const { recording } = await tab.record.start();
      assert.ok(recording);
      assert.ok(!recordings.has(recording), 'Each start should allocate a new id');
      recordings.add(recording);
      await changeFrame(tab);
      assert.equal((await tab.record.stop()).recording, recording);
      assert.equal((await tab.record.status()).active, false);
      await timeline(harness, recording);
      const { path } = await tab.record.export(recording);
      assert.match(await readFile(path, 'utf8'), /data:image\/jpeg;base64,/);
    };

    await cycle();
    await cycle();
    await navigate(tab, `${harness.urls.main}/input-next.html`);
    await cycle();
    const worker = await extensionWorker(harness);
    await worker.evaluate(`chrome.debugger.detach({ tabId: ${tab.tabId} })`);
    await cycle();
  });
});

test('losing the browser connection finalises a captured recording and leaves it exportable', { timeout: 90_000 }, async () => {
  await withHarness({}, async (harness) => {
    const tab = await openG4Page(harness, 'Connection loss', `${harness.urls.main}/input.html`);
    const { recording } = await tab.record.start();
    await changeFrame(tab);
    const timelinePath = join(stateFolder(harness), 'recordings', recording, 'timeline.json');
    await harness.restartBrowser();
    await waitFor(() => readFile(timelinePath, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return '';
    }), Boolean, 'Connection loss writes the completed timeline');
    await timeline(harness, recording);
    const fresh = await openG4Page(harness, 'After reconnect', `${harness.urls.main}/input-next.html`);
    assert.equal((await fresh.record.status()).active, false);
    await waitFor(() => overlayVisible(fresh.page, 'agent-field'), Boolean, 'Reconnection leaves the effects visible');
    const { path } = await fresh.record.export(recording);
    assert.match(await readFile(path, 'utf8'), /data:image\/jpeg;base64,/);
  });
});
