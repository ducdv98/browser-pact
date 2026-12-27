import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createSpace, expectToolError, toolResult, waitFor } from './g1-tools.ts';
import { extensionWorker } from './g3-tools.ts';
import { withHarness } from './harness.ts';
import { dockOn } from './person.ts';

async function waitForScriptExit(pid: number) {
  await waitFor(async () => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      return false;
    }
  }, (alive) => !alive, 'The watchdog should kill and reap the script');
}

test('browser_run uses real input, stops on takeover and drops commands queued while paused', { timeout: 60_000 }, async () => {
  await withHarness({}, async (harness) => {
    const { callTool, callToolReply, directory, person, pids, urls } = harness;
    const { tabId, windowId } = await createSpace(harness, 0, 'Script stops', `${urls.main}/input.html`);
    const page = await person.connectTab(tabId);
    const dock = dockOn(page);
    const run = (script: string) => callTool(0, 'browser_run', { tabId, script });

    const result = toolResult<{ ok: boolean; steps: number; result: unknown; trail: { op: string; line: number }[] }>(
      await callTool(0, 'browser_run', {
        tabId, args: { name: 'Ada' },
        script: "await fill('#editor', args.name);\nawait click('#agent');\nreturn [await evaluate(() => document.querySelector('#editor').value), await evaluate('NaN')];",
      }),
    );
    assert.equal(result.ok, true);
    assert.equal(result.steps, 4);
    assert.deepEqual(result.trail.map(({ op, line }) => [op, line]), [['fill', 1], ['click', 2], ['evaluate', 3], ['evaluate', 3]]);
    assert.deepEqual(result.result, ['Ada', null]);
    assert.equal(await page.evaluate("document.querySelector('#status').value"), 'Agent target clicked');

    const failed = await callToolReply(0, 'browser_run', { tabId, script: "assert(false, 'Expected failure');" });
    assert.ok(Array.isArray(failed.content));
    const failureText = failed.content.filter((block) => block.type === 'text').map((block) => block.text);
    const failure = JSON.parse(failureText[0]);
    assert.equal(failure.error.code, 'SCRIPT_ERROR');
    assert.equal(failureText[0], JSON.stringify(failure), 'The JSON script result should be compact');
    assert.match(failureText[1], /Input lab/);
    const log = await readFile(join(directory, 'browser-pact-home/logs', `mcp-${pids.agents[0]}.log`), 'utf8');
    const outcomes = log.trimEnd().split('\n').map((line) => JSON.parse(line)).filter(({ tool }) => tool === 'browser_run');
    assert.deepEqual(outcomes.map(({ outcome }) => outcome), ['ok', 'SCRIPT_ERROR']);
    assert.doesNotMatch(log, /Ada|Expected failure|input\.html|Script stops/);

    for (const [label, command, step] of [
      ['running', "await evaluate('new Promise(() => { window.running = true; })');", 1],
      ['sleeping', "await evaluate('window.sleeping = true');\nawait sleep(5000);", 2],
    ] as const) {
      const pending = run(`try { ${command} } catch {}\nawait evaluate('window.late = true');`);
      await waitFor(() => page.evaluate(`window.${label}`), Boolean, `The script should be ${label}`);
      if (label === 'sleeping') await delay(100);
      await dock.click('Take over');
      assert.match(expectToolError(await pending, 'USER_IN_CONTROL'), new RegExp(`stopped at step ${step}, line ${step}`));
      await dock.click('Give back');
      assert.equal(await page.evaluate('window.late'), undefined);
    }

    await dock.click('Pause');
    const paused = await callToolReply(0, 'browser_run', {
      tabId, script: "await evaluate('window.queuedRan = true');", timeoutMs: 1000,
    });
    assert.ok(Array.isArray(paused.content));
    const pausedText = paused.content.filter((block) => block.type === 'text').map((block) => block.text);
    assert.match(pausedText[0], /TIMEOUT/);
    assert.match(pausedText[1], /waits for Resume/);
    await dock.click('Resume');
    const resumed = toolResult<{ result: boolean }>(await run("return evaluate('window.queuedRan ?? false');"));
    assert.equal(resumed.result, false);

    const closing = run("await evaluate('window.readyToClose = true');\nawait sleep(5000);");
    await waitFor(() => page.evaluate('window.readyToClose'), Boolean, 'The script should be ready for the Space to close');
    await person.extension.evaluate(`chrome.windows.remove(${windowId})`);
    expectToolError(await closing, 'SPACE_CLOSED');
  });
});

test('losing the broker stops a script that is waiting locally', { timeout: 30_000 }, async () => {
  await withHarness({}, async (harness) => {
    const { tabId } = await createSpace(harness, 0, 'Browser disconnect', harness.urls.main);
    const page = await harness.person.connectTab(tabId);
    const running = harness.callTool(0, 'browser_run', { tabId, script: `
      await evaluate(pid => { window.scriptPid = pid; }, process.pid);
      await sleep(10000);
    ` });
    void running.catch(() => undefined);
    const pid = await waitFor(() => page.evaluate<number>('window.scriptPid'), (pid) => Number.isSafeInteger(pid) && pid > 0,
      'The script should publish its PID');
    process.kill(harness.pids.broker, 'SIGKILL');
    expectToolError(await running, 'EXTENSION_NOT_CONNECTED');
    await waitForScriptExit(pid);
  });
});

test('moving a tab out of its Space stops a sleeping script even if the Space stays open', { timeout: 30_000 }, async () => {
  await withHarness({}, async (harness) => {
    const { tabId, windowId } = await createSpace(harness, 0, 'Tab moves', `${harness.urls.main}/input.html`);
    await harness.person.openTab(windowId, `${harness.urls.main}/input-next.html`);
    const page = await harness.person.connectTab(tabId);
    const running = harness.callTool(0, 'browser_run', { tabId, script: `
      await evaluate('window.readyToMove = true');
      await sleep(10000);
      await evaluate('window.afterMove = true');
    ` });
    void running.catch(() => undefined);
    await waitFor(() => page.evaluate('window.readyToMove'), Boolean, 'The run should be ready to sleep');
    await harness.person.extension.evaluate(`chrome.windows.create({ tabId: ${tabId} })`);
    expectToolError(await running, 'TAB_NOT_IN_SPACE');
    assert.ok((await harness.person.tabsInWindow(windowId)).length > 0);
    assert.equal(await page.evaluate('window.afterMove'), undefined);
  });
});

test('an empty scripted wait fails validation and a timed-out upload releases chooser interception', { timeout: 30_000 }, async () => {
  await withHarness({}, async (harness) => {
    const { tabId } = await createSpace(harness, 0, 'Upload times out', `${harness.urls.main}/files.html`);
    const page = await harness.person.connectTab(tabId);
    const run = (script: string, timeoutMs: number) => harness.callToolReply(0, 'browser_run', { tabId, script, timeoutMs });
    const empty = await run("await wait('');", 1000);
    assert.match(JSON.stringify(empty.content), /BAD_REQUEST/);

    const worker = await extensionWorker(harness);
    await worker.evaluate(`globalThis.interceptionChanges = [];
      const send = chrome.debugger.sendCommand.bind(chrome.debugger);
      chrome.debugger.sendCommand = async (target, method, params) => {
        const reply = await send(target, method, params);
        if (target.tabId === ${tabId} && method === 'Page.setInterceptFileChooserDialog') {
          interceptionChanges.push(params.enabled);
        }
        return reply;
      };`);
    // Leave the button clickable while preventing it from opening the chooser.
    await page.evaluate("document.querySelector('#chooser').onclick = null");
    const upload = join(harness.directory, 'receipt.txt');
    await writeFile(upload, 'receipt');
    const timedOut = await run(`await upload('#chooser', [${JSON.stringify(upload)}]);`, 2500);
    assert.match(JSON.stringify(timedOut.content), /TIMEOUT/);
    await waitFor(() => worker.evaluate<boolean[]>('interceptionChanges'),
      (changes) => changes.join(',') === 'true,false', 'Clear the chooser interception after the run aborts');
  });
});

test('a server killed with SIGKILL leaves no script child', { timeout: 30_000 }, async () => {
  await withHarness({}, async (harness) => {
    const { tabId } = await createSpace(harness, 0, 'Script watchdog', harness.urls.main);
    const page = await harness.person.connectTab(tabId);
    const running = harness.callToolReply(0, 'browser_run', { tabId, script: `
      await evaluate(pid => { window.scriptPid = pid; }, process.pid);
      while (true) {}
    ` });
    void running.catch(() => undefined);
    const pid = await waitFor(() => page.evaluate<number>('window.scriptPid'), Number.isSafeInteger, 'The script should publish its PID');
    assert.ok(pid > 0);
    process.kill(harness.pids.agents[0], 'SIGKILL');
    await assert.rejects(running);
    await waitForScriptExit(pid);
  });
});
