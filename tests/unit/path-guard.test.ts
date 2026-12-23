import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { checkHostPath } from '../../mcp/evaluation-file.ts';
import { releaseDirectory } from './g5-fixtures.ts';

function setEnv(t: TestContext, name: string, value: string | undefined) {
  const prior = process.env[name];
  const apply = (next: string | undefined) => {
    if (next === undefined) delete process.env[name];
    else process.env[name] = next;
  };
  apply(value);
  t.after(() => apply(prior));
}

/** A home of its own beside a folder outside it. Folders in `folders` are made in the home. */
function fixture(t: TestContext, folders: string[] = []) {
  const directory = realpathSync(releaseDirectory(t));
  const home = join(directory, 'home');
  const outside = join(directory, 'outside');
  for (const folder of [outside, home, ...folders.map((name) => join(home, name))]) mkdirSync(folder, { recursive: true });
  setEnv(t, 'HOME', home);
  setEnv(t, 'BROWSER_PACT_HOME', undefined);
  setEnv(t, 'BROWSER_PACT_ALLOW_PATHS', undefined);
  return { home, outside };
}

const refused = (path: string, mode: 'read' | 'write') => (
  assert.rejects(checkHostPath(path, mode), { code: 'BAD_REQUEST' }, `${mode} ${path}`)
);
async function allowed(path: string, mode: 'read' | 'write') {
  await assert.doesNotReject(checkHostPath(path, mode), `${mode} ${path}`);
}

test('only absolute paths are taken, and ordinary folders can be read and written', async (t) => {
  const { home, outside } = fixture(t, ['Documents']);
  for (const mode of ['read', 'write'] as const) {
    await refused('Documents/cart.txt', mode);
    await refused('~/Documents/cart.txt', mode);
    await allowed(join(home, 'Documents/cart.txt'), mode);
    await allowed(join(outside, 'cart.txt'), mode);
    // The name rules are for the home folder only.
    await allowed(join(outside, '.cart'), mode);
  }
});

test('dot folders of the home can be neither read nor written', async (t) => {
  const { home } = fixture(t, ['.ssh', '.config/app']);
  for (const mode of ['read', 'write'] as const) {
    for (const path of ['.ssh/id_test', '.config/app/settings.json', '.netrc', '.not-there-yet/file']) await refused(join(home, path), mode);
  }
});

test('the Library is refused except for its synced folders', async (t) => {
  const { home } = fixture(t, ['Library/Mail', 'Library/Mobile Documents', 'Library/CloudStorage/Drive']);
  for (const mode of ['read', 'write'] as const) {
    await refused(join(home, 'Library/Mail/inbox'), mode);
    await refused(join(home, 'Library/settings.plist'), mode);
    await allowed(join(home, 'Library/Mobile Documents/cart.txt'), mode);
    await allowed(join(home, 'Library/CloudStorage/Drive/cart.txt'), mode);
  }
});

test('nothing is written to the state folder, and only its bundles are read', async (t) => {
  const { home, outside } = fixture(t);
  // The rule goes with the state folder, wherever it is.
  const moved = join(outside, 'state');
  for (const state of [join(home, '.browser-pact'), moved]) {
    for (const folder of ['reports', 'recordings', 'captures', 'run']) mkdirSync(join(state, folder), { recursive: true });
    if (state === moved) process.env.BROWSER_PACT_HOME = moved;
    for (const path of ['reports/a/report.md', 'recordings/a/recording.html', 'captures/a.png']) {
      await allowed(join(state, path), 'read');
      await refused(join(state, path), 'write');
    }
    for (const path of ['token', 'run/broker.sock', 'settings.json']) {
      await refused(join(state, path), 'read');
      await refused(join(state, path), 'write');
    }
  }
});

test('files that tools load from a project can be read but not written', async (t) => {
  const { home } = fixture(t, ['work/.git', 'work/.vscode']);
  for (const path of ['work/.git/config', 'work/.envrc', 'work/.vscode/tasks.json', 'work/.mcp.json']) {
    await allowed(join(home, path), 'read');
    await refused(join(home, path), 'write');
  }
});

test('a symlink gets the rules of the place it leads to', async (t) => {
  const { home, outside } = fixture(t, ['.ssh', 'work/.git']);
  writeFileSync(join(home, '.ssh/id_test'), 'fixture');
  symlinkSync(join(home, '.ssh'), join(outside, 'folder'));
  symlinkSync(join(home, '.ssh/id_test'), join(outside, 'file.txt'));
  symlinkSync(join(home, 'work/.git'), join(outside, 'repository'));
  for (const mode of ['read', 'write'] as const) {
    await refused(join(outside, 'folder/id_test'), mode);
    await refused(join(outside, 'folder/new'), mode);
    await refused(join(outside, 'file.txt'), mode);
  }
  await refused(join(outside, 'repository/config'), 'write');
  // The check answers with the real path, so that the tool opens what was checked.
  symlinkSync(home, join(outside, 'home'));
  assert.equal(await checkHostPath(join(outside, 'home/cart.txt'), 'write'), join(home, 'cart.txt'));
  // The system follows a link before it applies "..".
  writeFileSync(join(home, '.netrc'), 'fixture');
  await refused(`${outside}/folder/../.netrc`, 'read');
});

test('a protected folder is known by its identity when its path says nothing', async (t) => {
  const { home, outside } = fixture(t, ['.ssh', 'Library/Mail', '.browser-pact']);
  for (const [link, folder] of [['keys', '.ssh'], ['mail', 'Library'], ['state', '.browser-pact']]) {
    symlinkSync(join(home, folder), join(outside, link));
    // The folder of this file does not exist, so its path cannot be resolved and names no folder of the home.
    for (const mode of ['read', 'write'] as const) await refused(join(outside, link, 'missing/file'), mode);
  }
});

test('names are compared without case on macOS', async (t) => {
  const { home } = fixture(t);
  const { platform } = process;
  t.after(() => Object.defineProperty(process, 'platform', { value: platform }));
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  for (const mode of ['read', 'write'] as const) {
    await refused(join(home, 'LIBRARY/Mail/inbox'), mode);
    await refused(join(home.toUpperCase(), '.ssh/id_test'), mode);
    await allowed(join(home, 'library/cloudstorage/cart.txt'), mode);
  }
});

test('BROWSER_PACT_ALLOW_PATHS opens the folders it names, but never the state folder', async (t) => {
  const { home } = fixture(t, ['.config/app', '.config/other', 'Library/Fonts', '.browser-pact/run']);
  process.env.BROWSER_PACT_ALLOW_PATHS = [
    join(home, '.config/app'), join(home, 'Library/Fonts'), join(home, '.browser-pact'), 'relative/folder',
  ].join(delimiter);
  await allowed(join(home, '.config/app/settings.json'), 'read');
  await allowed(join(home, 'Library/Fonts/cart.ttf'), 'read');
  await allowed(join(home, 'Library/Fonts/cart.ttf'), 'write');
  await refused(join(home, '.config/other/settings.json'), 'read');
  await refused(join(home, '.browser-pact/token'), 'read');
  await refused(join(home, '.browser-pact/token'), 'write');
});
