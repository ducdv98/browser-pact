import assert from 'node:assert/strict';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { PANEL_PORT } from '../../extension/src/panel/messages.ts';
import type { PanelUpdate } from '../../extension/src/panel/messages.ts';
import type { SpaceSummary } from '../../shared/protocol.ts';
import { expectToolError, toolResult, waitFor } from './g1-tools.ts';
import { pngSize } from './g2-tools.ts';
import { extensionWorker } from './g3-tools.ts';
import type { Harness } from './g3-tools.ts';
import { changeFrame, openG4Page, overlayVisible, stateFolder, timeline, waitForRequest } from './g4-tools.ts';
import { withHarness } from './harness.ts';
import { dockOn } from './person.ts';

async function reclaim(harness: Harness, spaceId: number) {
  await waitFor(async () => {
    const result = await harness.callTool(0, 'spaces_list');
    if (typeof result === 'string') {
      expectToolError(result, 'EXTENSION_NOT_CONNECTED');
      return false;
    }
    return toolResult<{ spaces: SpaceSummary[] }>(result).spaces.some((space) =>
      space.spaceId === spaceId && space.ownerConnected);
  }, Boolean, 'The Agent should reconnect to the same Space');
  toolResult(await harness.callTool(0, 'space_claim', { spaceId }));
}

test('a recording start queued while paused is cancelled before reconnect', { timeout: 45_000 }, async () => {
  await withHarness({}, async (harness) => {
    const tab = await openG4Page(harness, 'Pending recording', `${harness.urls.main}/input.html`);
    const worker = await extensionWorker(harness);
    await worker.evaluate(`globalThis.screencastStarts = 0;
      const send = chrome.debugger.sendCommand.bind(chrome.debugger);
      chrome.debugger.sendCommand = (target, method, params) => {
        if (target.tabId === ${tab.tabId} && method === 'Page.startScreencast') globalThis.screencastStarts++;
        return send(target, method, params);
      };`);
    await dockOn(tab.page).click('Pause');
    await waitFor(tab.readSpace, (space) => space?.control === 'AGENT_PAUSED', 'Pause before starting a recording');
    const recordings = join(stateFolder(harness), 'recordings');
    await mkdir(recordings, { recursive: true, mode: 0o700 });
    const pending = tab.call('record', { action: 'start' });
    void pending.catch(() => undefined);
    const badge = () => worker.evaluate<string>('chrome.action.getBadgeText({})');
    await waitFor(() => readdir(recordings), (entries) => entries.length > 0, 'The recording start should be pending');
    assert.notEqual(await badge(), 'REC');
    assert.equal(await overlayVisible(tab.page, 'recording-mark'), false);
    assert.equal((await tab.record.status()).active, false);
    assert.equal(await worker.evaluate('globalThis.screencastStarts'), 0);

    process.kill(harness.pids.broker, 'SIGKILL');
    expectToolError(await pending, 'EXTENSION_NOT_CONNECTED');
    await reclaim(harness, tab.spaceId);
    await waitFor(() => overlayVisible(tab.page, 'agent-field'), Boolean, 'Reclaim should restore the normal overlay');
    await waitFor(badge, (text) => text === '1', 'The recording badge should clear after the disconnect');
    assert.deepEqual(await tab.record.status(), { active: false, frames: 0, bytes: 0 });
    assert.deepEqual(await readdir(join(stateFolder(harness), 'recordings')), []);

    const { recording } = await tab.record.start();
    await changeFrame(tab);
    assert.equal((await tab.record.stop()).recording, recording);
    assert.equal(await worker.evaluate('globalThis.screencastStarts'), 1, 'Only the explicit new start should reach Chrome');
  });
});

test('a disconnect freezes the report and clears the open panel even while recording start awaits its reply', { timeout: 45_000 }, async () => {
  await withHarness({ workerSetup: `
    // Withhold the recording's panel acknowledgement after it has reached the worker.
    const connect = chrome.runtime.connectNative.bind(chrome.runtime);
    chrome.runtime.connectNative = (name) => {
      const port = connect(name);
      let recordingRequest;
      port.onMessage.addListener((request) => {
        if (request.op === 'panel.report' && request.args?.recording) recordingRequest = request.id;
      });
      const post = port.postMessage.bind(port);
      port.postMessage = (message) => {
        if (message.t === 'res' && message.id === recordingRequest) return;
        post(message);
      };
      return port;
    };
  ` }, async (harness) => {
    const tab = await openG4Page(harness, 'Connection loss evidence', `${harness.urls.main}/input.html`);
    const panelTab = await harness.person.openTab(tab.windowId, `chrome-extension://${harness.extensionId}/panel.html`);
    const panel = await harness.person.connectTab(panelTab);
    await panel.evaluate(`(() => {
      const port = chrome.runtime.connect({ name: ${JSON.stringify(PANEL_PORT)} });
      globalThis.panelPort = port;
      port.onMessage.addListener((message) => { globalThis.panelUpdate = message; });
      port.postMessage({ type: 'watch', windowId: ${tab.windowId} });
      return chrome.tabs.update(${tab.tabId}, { active: true });
    })()`);
    const panelUpdate = () => panel.evaluate<Extract<PanelUpdate, { type: 'state' }> | null>('globalThis.panelUpdate ?? null');
    await waitFor(panelUpdate, (value) => value?.state?.tabId === tab.tabId, 'The panel should watch the Space tab');

    await tab.report.start('Connection loss report');
    await tab.report.step('Open checkout');
    await tab.report.step('Submit the order');
    await tab.page.evaluate(`(async () => {
      console.warn('Console before disconnect');
      await fetch('/order-api?before-disconnect');
    })()`);
    await waitForRequest(tab, '/order-api?before-disconnect', 200);
    const before = await tab.report.get();
    const pending = tab.call('record', { action: 'start' });
    void pending.catch(() => undefined);
    const live = await waitFor(panelUpdate, (value) => !!value?.state?.recording && !!value.state.report &&
      !!value.traffic?.network.some(({ url }) => url.endsWith('?before-disconnect')) &&
      value.traffic.console.some(({ text }) => text === 'Console before disconnect'), 'The worker should deliver report, recording and traffic data');
    assert.ok(live?.state?.report?.report.steps.some(({ title }) => title === 'Submit the order'));
    const { recording } = await changeFrame(tab);
    assert.ok(recording);

    process.kill(harness.pids.broker, 'SIGKILL');
    expectToolError(await pending, 'EXTENSION_NOT_CONNECTED');
    const frozen = await tab.report.get();
    assert.deepEqual(frozen.report, { ...before.report, frozen: true });
    const { dir } = await tab.report.export();
    assert.deepEqual(JSON.parse(await readFile(join(dir, 'report.json'), 'utf8')), frozen.report);
    assert.ok(pngSize(await readFile(join(dir, 'step-1.png'))).width > 0);

    await reclaim(harness, tab.spaceId);
    assert.equal((await tab.record.status()).active, false);
    await tab.page.evaluate(`(async () => {
      console.warn('Console after reconnect');
      await fetch('/order-api?after-reconnect');
    })()`);
    const fresh = await waitFor(panelUpdate, (value) => !!value?.traffic?.network.some(({ url }) => url.endsWith('?after-reconnect')) &&
      value.traffic.console.some(({ text }) => text === 'Console after reconnect'), 'The panel should capture fresh traffic after reconnect');
    assert.equal(fresh?.state?.report, undefined);
    assert.equal(fresh?.state?.recording, undefined);
    assert.ok(fresh?.traffic?.network.every(({ url }) => !url.endsWith('?before-disconnect')));
    assert.ok(fresh?.traffic?.console.every(({ text }) => text !== 'Console before disconnect'));
    assert.match(expectToolError(await tab.call('report', { action: 'step', step: 'Late step' }), 'BAD_REQUEST'), /frozen/);
    assert.deepEqual(await tab.report.get(), frozen);

    const captured = await timeline(harness, recording);
    assert.ok(captured.steps.some(({ title }) => title === 'Submit the order'));
    const { path } = await tab.record.export(recording);
    assert.match(await readFile(path, 'utf8'), /data:image\/jpeg;base64,/);
  });
});
