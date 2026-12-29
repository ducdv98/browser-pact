import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { TabSummary } from '../../shared/protocol.ts';
import { calls, downloadText, onPage } from './page-fixture.ts';

async function setup(t: Parameters<typeof onPage>[0]) {
  const context = await onPage(t, '/files');
  const { stateFolder } = context.harness;
  const home = join(stateFolder, 'home');
  // Files of the computer that no rule protects: the harness keeps the Agent's home inside its state folder.
  const work = await mkdtemp(join(tmpdir(), 'bp-files-'));
  t.after(() => rm(work, { recursive: true, force: true }));
  const file = async (name: string, text: string) => {
    const path = join(work, name);
    await writeFile(path, text);
    return path;
  };
  return { ...context, stateFolder, home, work, file };
}

test('browser_upload fills a file input and a chooser, in frames too, under the host file rules', { timeout: 120_000 }, async (t) => {
  const { site, call, refuses, tabId, stateFolder, home, work, file } = await setup(t);
  const first = await file('first.txt', 'first fixture');
  const second = await file('second.txt', 'second fixture');
  const upload = (target: string, files: string[]) => call('browser_upload', { tabId, target, files });

  assert.deepEqual(await upload('#upload', [first, second]), { uploaded: 2, via: 'input' });
  await site.saw('top upload first.txt=first fixture,second.txt=second fixture');
  assert.deepEqual(await upload('#chooser', [second]), { uploaded: 1, via: 'chooser' });
  await site.saw('top veiled second.txt=second fixture');
  assert.deepEqual(await upload('#detached', [first]), { uploaded: 1, via: 'chooser' });
  await site.saw('top detached first.txt=first fixture');
  const snapshot = await call<string>('browser_snapshot', { tabId, scope: 'full_page' });
  for (const frame of ['same', 'cross']) {
    const ref = snapshot.split('\n').find((line) => line.includes(`"In ${frame}"`))?.match(/@\d+/)?.[0];
    assert.ok(ref, snapshot);
    await upload(ref, [first]);
    await site.saw(`${frame} inframe first.txt=first fixture`);
  }
  await refuses('browser_upload', { tabId, target: '#nothing', files: [first] }, /^INPUT_INTERRUPTED: .*did not open a file chooser.*1 of 1 clicks/);

  // The same rules for this computer's files as in Chrome.
  const privateFolder = join(home, '.private');
  await mkdir(privateFolder);
  await writeFile(join(privateFolder, 'private.txt'), 'protected fixture');
  await symlink(join(privateFolder, 'private.txt'), join(work, 'link.txt'));
  const seen = site.log.length;
  for (const path of [join(privateFolder, 'private.txt'), join(work, 'link.txt'), join(stateFolder, 'settings.json')]) {
    await refuses('browser_upload', { tabId, target: '#upload', files: [first, path] }, /^BAD_REQUEST: /);
  }
  await refuses('browser_upload', { tabId, target: '#upload', files: ['relative.txt'] }, /^BAD_REQUEST: /);
  await refuses('browser_upload', { tabId, target: '#upload', files: [stateFolder] }, /^BAD_REQUEST: /);
  await delay(300);
  assert.equal(site.log.length, seen, site.log.join('; '));
});

test('browser_downloads lists, waits for and saves the downloads of the Space, under the host file rules', { timeout: 120_000 }, async (t) => {
  const { call, refuses, harness, tabId, spaceId, home, work } = await setup(t);
  const downloads = (args: Record<string, unknown>) => call('browser_downloads', { spaceId, ...args });
  assert.deepEqual(await downloads({ action: 'list' }), { downloads: [] });

  await call('browser_click', { tabId, target: '#download' });
  const download = await downloads({ action: 'wait', timeoutMs: 10_000 });
  assert.ok(Number.isInteger(download.id));
  assert.match(download.filename, /Downloads\/receipt\.txt$/);
  assert.equal(download.state, 'complete');
  assert.equal(download.bytes, Buffer.byteLength(downloadText));
  assert.match(download.url, /\/receipt$/);
  assert.ok((await downloads({ action: 'list' })).downloads.some(({ id }: { id: number }) => id === download.id));

  const path = join(work, 'saved-receipt.txt');
  const save = (target: string, overwrite = false) =>
    ({ spaceId, action: 'save', downloadId: download.id, path: target, overwrite });
  await writeFile(path, 'existing');
  await refuses('browser_downloads', save(path), /^BAD_REQUEST: .*already exists/);
  assert.equal(await readFile(path, 'utf8'), 'existing');
  await call('browser_downloads', save(path, true));
  assert.equal(await readFile(path, 'utf8'), downloadText);
  assert.equal((await stat(path)).mode & 0o777, 0o600);

  const keys = join(home, '.ssh');
  await mkdir(keys, { recursive: true });
  await symlink(join(keys, 'planted'), join(work, 'file-link'));
  await symlink(join(home, '.config/planted'), join(work, 'folder-link'));
  for (const name of ['file-link', 'folder-link', 'folder-link/missing/file']) {
    await refuses('browser_downloads', save(join(work, name), true), /^BAD_REQUEST: /);
  }
  assert.deepEqual(await readdir(keys), []);

  // Another Agent is not told of them.
  const other = calls(await harness.agent('Other'));
  await other.refuses('browser_downloads', { spaceId, action: 'list' }, /^NOT_OWNER|owner/i);
  const own = await other.call('spaces_create', { name: 'Other' });
  assert.deepEqual(await other.call('browser_downloads', { spaceId: own.spaceId, action: 'list' }), { downloads: [] });
});

test('a download in a new tab or a popup that closes belongs to the Space, and one of the Person does not', { timeout: 120_000 }, async (t) => {
  const { site, call, refuses, person, tabId, spaceId } = await setup(t);
  const downloads = (args: Record<string, unknown>) => call('browser_downloads', { spaceId, ...args });
  await call('browser_click', { tabId, target: '#newtab' });
  const first = await downloads({ action: 'wait', timeoutMs: 10_000 });
  assert.equal(first.state, 'complete');

  const receipt = await call<{ popups: { tabId: number }[] }>('browser_click', { tabId, target: '#popup' });
  assert.equal(receipt.popups.length, 1);
  const [{ tabId: popup }] = receipt.popups;
  await refuses('browser_click', { tabId: popup, target: '#download-close', waitForText: 'Never present' },
    /^TAB_CLOSED: .*download/i);
  const second = await downloads({ action: 'wait', timeoutMs: 10_000 });
  assert.notEqual(second.id, first.id);
  assert.equal(second.state, 'complete');
  const { tabs } = await call<{ tabs: TabSummary[] }>('browser_tabs', { spaceId, action: 'list' });
  assert.ok(!tabs.some((tab) => tab.tabId === popup));

  // What the Person downloads after Take over is not the Agent's.
  await call('browser_navigate', { tabId, url: site.url('/popup') });
  await person.press('Alt_L', 'Shift_L', 'k');
  await delay(500);
  await refuses('browser_click', { tabId, target: '#download-close' }, /^USER_IN_CONTROL/);
  await person.press('Tab');
  await person.press('Return');
  await delay(1_500);
  await person.press('Alt_L', 'Shift_L', 'k');
  await call('space_wait_for_control', { spaceId, timeoutMs: 10_000 });
  assert.equal((await downloads({ action: 'list' })).downloads.length, 2);
});

test('a chooser that nothing can catch still gets the files, and the Agent is told that it is open', { timeout: 120_000 }, async (t) => {
  const { site, call, tabId, file, person } = await setup(t);
  const only = await file('only.txt', 'sealed fixture');
  const result = await call('browser_upload', { tabId, target: '#closed', files: [only] });
  assert.equal(result.via, 'chooser');
  assert.match(result.note, /chooser.*Ask the Person to close it/);
  await site.saw('top sealed only.txt=sealed fixture');
  await person.press('Escape');
});

test('an upload behind a confirm reports the dialog, and works once it is answered', { timeout: 120_000 }, async (t) => {
  const { site, call, refuses, tabId, file } = await setup(t);
  const only = await file('only.txt', 'asked fixture');
  const upload = { tabId, target: '#asked', files: [only] };
  await refuses('browser_upload', upload, /^ELEMENT_NOT_ACTIONABLE: .*dialog \(confirm\).*Attach\?/);
  await call('browser_dialog', { tabId, accept: true });
  assert.deepEqual(await call('browser_upload', upload), { uploaded: 1, via: 'chooser' });
  await site.saw('top veiled only.txt=asked fixture');
});
