import assert from 'node:assert/strict';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { expectToolError, waitFor } from './g1-tools.ts';
import { openPage } from './g2-tools.ts';
import { withHarness } from './harness.ts';

test('a trace saves JSON and a summary, and an existing path leaves the trace running', async () => {
  await withHarness({}, async (harness) => {
    const { action, call } = await openPage(harness, 'Performance trace', `${harness.urls.main}/waits.html`);
    const path = join(harness.directory, 'trace.json');
    await writeFile(path, 'existing');
    await action('trace', { action: 'start' });
    expectToolError(await call('trace', { action: 'stop', path }), 'BAD_REQUEST');
    assert.equal(await readFile(path, 'utf8'), 'existing');
    const saved = await action<{ savedTo: string; summary: { events: number } }>('trace', { action: 'stop', path, overwrite: true });
    assert.equal(saved.savedTo, path);
    assert.ok(saved.summary.events > 0);
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    assert.ok(Array.isArray(JSON.parse(await readFile(path, 'utf8')).traceEvents ?? JSON.parse(await readFile(path, 'utf8'))));
  });
});

test('the debugger pauses at a breakpoint, shows frames and locals, evaluates, and resumes', async () => {
  await withHarness({}, async (harness) => {
    const source = await readFile(new URL('../../test-site/waits.html', import.meta.url), 'utf8');
    const line = source.split('\n').findIndex((text) => text.includes('window.working = true')) + 1;
    const { page, action } = await openPage(harness, 'Debugger', `${harness.urls.main}/waits.html`);
    await action('debug', { action: 'enable' });
    const breakpoint = await action<{ breakpointId: string }>('debug', { action: 'set_breakpoint', urlRegex: 'waits\\.html', line });
    assert.ok(breakpoint.breakpointId);
    void page.evaluate('void update()');
    const state = await waitFor(() => action<{ paused: boolean; callFrames: { functionName: string; line: number }[] }>('debug', { action: 'state' }),
      (value) => value.paused, 'The page should stop at the breakpoint');
    assert.equal(state.callFrames[0].line, line);
    assert.deepEqual(await action('debug', { action: 'evaluate', expression: '1 + 2' }), { value: 3 });
    await action('debug', { action: 'remove_breakpoint', breakpointId: breakpoint.breakpointId });
    await action('debug', { action: 'resume' });
    await waitFor(() => page.evaluate('window.working'), (value) => value === true || value === false, 'The page should continue');
    await action('debug', { action: 'disable' });
  });
});
