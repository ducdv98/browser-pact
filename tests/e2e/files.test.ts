import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { STATE_FOLDER_ENV } from '../../shared/identity.ts';
import { downloadText } from '../../test-site/server.ts';
import { expectToolError, toolResult, waitFor } from './g1-tools.ts';
import { openPage, textBlock } from './g2-tools.ts';
import { withHarness } from './harness.ts';

test('uploads bytes through a file input and chooser, and saves real downloads with overwrite protection', async () => {
  await withHarness({}, async (harness) => {
    const { page, call, action, spaceId } = await openPage(harness, 'Upload and download', `${harness.urls.files}/files.html`);
    const first = join(harness.directory, 'first.txt');
    const second = join(harness.directory, 'second.txt');
    const privateFolder = join(harness.directory, 'home', '.private');
    const privateFile = join(privateFolder, 'private.txt');
    await mkdir(privateFolder);
    await Promise.all([
      writeFile(first, 'first fixture'), writeFile(second, 'second fixture'), writeFile(privateFile, 'protected fixture'),
    ]);

    await action('upload', { target: '#upload', files: [first, second] });
    const direct = () => page.evaluate<string>('document.querySelector("#direct").value');
    assert.deepEqual(JSON.parse(await waitFor(direct, Boolean, 'Direct input should get both files')),
      [['first.txt', 'first fixture'], ['second.txt', 'second fixture']]);
    await action('upload', { target: '#chooser', files: [second] });
    const chosen = () => page.evaluate<string>('document.querySelector("#chosen").value');
    assert.deepEqual(JSON.parse(await waitFor(chosen, Boolean, 'The chooser should select the file')),
      [['second.txt', 'second fixture']]);
    expectToolError(await call('upload', { target: '#upload', files: [privateFile] }), 'BAD_REQUEST');
    assert.deepEqual(JSON.parse(await direct()), [['first.txt', 'first fixture'], ['second.txt', 'second fixture']]);

    const downloads = (args: Record<string, unknown>) =>
      harness.callTool(0, 'browser_downloads', { spaceId, ...args });
    await action('click', { target: '#download' });
    const download = toolResult<{ id: number; filename: string; state: string }>(
      await downloads({ action: 'wait', timeoutMs: 10_000 }),
    );
    assert.ok(Number.isInteger(download.id));
    assert.match(download.filename, /receipt\.txt$/);
    assert.equal(download.state, 'complete');
    const list = toolResult<{ downloads: { id: number }[] }>(await downloads({ action: 'list' }));
    assert.ok(list.downloads.some(({ id }) => id === download.id));

    const path = join(harness.directory, 'saved-receipt.txt');
    const save = (overwrite = false) => downloads({ action: 'save', downloadId: download.id, path, overwrite });
    await writeFile(path, 'existing');
    expectToolError(await save(), 'BAD_REQUEST');
    assert.equal(await readFile(path, 'utf8'), 'existing');
    toolResult(await save(true));
    assert.equal(await readFile(path, 'utf8'), downloadText);
    assert.equal((await stat(path)).mode & 0o777, 0o600);
  });
});

test('joins popups to the Space and retains a download after the popup closes', async () => {
  await withHarness({}, async (harness) => {
    const { action, call, spaceId, readSpace } = await openPage(harness, 'Popup downloads', `${harness.urls.files}/files.html`);
    const receipt = await action<{ popups: { tabId: number }[] }>('click', { target: '#popup' });
    assert.equal(receipt.popups.length, 1);
    const [{ tabId }] = receipt.popups;
    assert.ok(Number.isInteger(tabId));
    const popup = await harness.person.connectTab(tabId);
    await waitFor(() => popup.evaluate('document.title'), (title) => title === 'Receipt popup', 'The popup should load');
    const space = await readSpace();
    assert.ok(space?.tabs.some((tab) => tab.tabId === tabId && tab.managed));

    const answer = await call('click', { tabId, target: '#download-close', waitForText: 'Never present' });
    assert.match(expectToolError(answer, 'TAB_CLOSED'), /download/i);
    const download = toolResult<{ id: number; filename: string }>(
      await harness.callTool(0, 'browser_downloads', { spaceId, action: 'wait', timeoutMs: 10_000 }),
    );
    assert.match(download.filename, /receipt\.txt$/);
    assert.ok(Number.isInteger(download.id));
    const after = await readSpace();
    assert.ok(after && !after.tabs.some((tab) => tab.tabId === tabId));
  });
});

test('JavaScript dialogs are reported, skip the snapshot, and can be answered while work is queued', async () => {
  await withHarness({}, async (harness) => {
    const { page, call, action, reply } = await openPage(harness, 'JavaScript dialogs', `${harness.urls.files}/files.html`);
    for (const [target, type, message, options, expected] of [
      ['#prompt', 'prompt', 'Shipment note?', { accept: true, promptText: 'Leave at reception' }, 'Leave at reception'],
      ['#confirm', 'confirm', 'Ship today?', { accept: false }, 'false'],
      ['#alert', 'alert', 'Check shipment', { accept: true }, 'alert closed'],
    ] as const) {
      const click = await reply('click', { target, snapshot: true });
      const { dialog } = JSON.parse(textBlock(click));
      assert.equal(dialog.type, type);
      assert.equal(dialog.message, message);
      assert.match(textBlock(click, 1), /^snapshot skipped: .*dialog/i);
      const queued = call('evaluate', { expression: 'document.querySelector("#answer").value' });
      await action('dialog', options);
      assert.equal(await queued, expected);
      assert.equal(await page.evaluate('document.querySelector("#answer").value'), expected);
    }
  });
});

test('no save follows a link into a protected folder, and no raw command gives a page a folder around one', async () => {
  await withHarness({}, async (harness) => {
    const { page, action, call, reply, spaceId } = await openPage(harness, 'Protected folders', `${harness.urls.files}/files.html`);
    const home = join(harness.directory, 'home');
    const keys = join(home, '.ssh');
    await mkdir(keys);
    await symlink(join(keys, 'planted'), join(harness.directory, 'file-link'));
    await symlink(join(home, '.config/planted'), join(harness.directory, 'folder-link'));
    const paths = ['file-link', 'folder-link', 'folder-link/missing/file'].map((name) => join(harness.directory, name));

    await action('click', { target: '#download' });
    const { id } = toolResult<{ id: number }>(await harness.callTool(0, 'browser_downloads', { spaceId, action: 'wait', timeoutMs: 10_000 }));
    await action('trace', { action: 'start' });
    await action('report', { action: 'start', title: 'Protected folders' });
    for (const path of paths) {
      expectToolError(await call('screenshot', { path, overwrite: true }), 'BAD_REQUEST');
      expectToolError(await call('trace', { action: 'stop', path, overwrite: true }), 'BAD_REQUEST');
      expectToolError(await call('report', { action: 'export', dir: path }), 'BAD_REQUEST');
      expectToolError(await harness.callTool(0, 'browser_downloads', {
        spaceId, action: 'save', downloadId: id, path, overwrite: true,
      }), 'BAD_REQUEST');
    }
    assert.deepEqual(await readdir(keys), []);
    await assert.rejects(stat(join(home, '.config')), { code: 'ENOENT' });
    // The trace went on, and an ordinary link still leads to its place.
    await symlink(join(harness.directory, 'traces'), join(harness.directory, 'ordinary'));
    await action('trace', { action: 'stop', path: join(harness.directory, 'ordinary/trace.json') });
    assert.ok((await stat(join(harness.directory, 'traces/trace.json'))).size > 0);

    await writeFile(join(keys, 'key'), 'protected fixture');
    const plain = join(harness.directory, 'plain');
    await mkdir(join(plain, 'below'), { recursive: true });
    await writeFile(join(plain, 'below/cart.txt'), 'plain fixture');
    await page.evaluate("document.querySelector('#upload').webkitdirectory = true");
    const { result } = JSON.parse(textBlock(await reply('cdp', { method: 'Runtime.evaluate', params: { expression: "document.querySelector('#upload')" } })));
    const give = (files: string[]) => call('cdp', { method: 'DOM.setFileInputFiles', params: { files, objectId: result.objectId } });
    const chosen = () => page.evaluate<string[]>("Array.from(document.querySelector('#upload').files, (file) => file.webkitRelativePath)");
    await symlink(home, join(harness.directory, 'home-link'));
    for (const folder of [home, join(harness.directory, 'home-link'), harness.directory, '/', harness.mcpServer.env[STATE_FOLDER_ENV]]) {
      expectToolError(await give([folder]), 'BAD_REQUEST');
      expectToolError(await give([plain, folder]), 'BAD_REQUEST');
    }
    assert.deepEqual(await chosen(), []);
    // Chrome gives a page no folder while other windows cover its own completely. Openbox opens all windows at one place.
    await page.command('Page.bringToFront');
    await give([plain]);
    await waitFor(chosen, (names) => names.join() === 'plain/below/cart.txt', 'The page should get the files of an ordinary folder');

    // The other raw commands that take paths of this computer.
    const drag = { type: 'drop', x: 1, y: 1, data: { items: [], files: [join(keys, 'key')], dragOperationsMask: 1 } };
    expectToolError(await call('cdp', { method: 'Input.dispatchDragEvent', params: drag }), 'UNSUPPORTED');
    for (const method of ['Page.setDownloadBehavior', 'Browser.setDownloadBehavior']) {
      expectToolError(await call('cdp', { method, params: { behavior: 'allow', downloadPath: keys } }), 'CDP_METHOD_DENIED');
    }
  });
});
