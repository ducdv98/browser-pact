import assert from 'node:assert/strict';
import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import fsPromises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { delimiter, dirname, join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { TestContext } from 'node:test';
import { checkHostPath } from '../../mcp/evaluation-file.ts';
import { saveHostFile } from '../../mcp/host-file.ts';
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

test('a link is followed to a place that does not exist yet', async (t) => {
  const { home, outside } = fixture(t, ['.ssh', 'work/.git', 'Documents']);
  const links = {
    file: join(home, '.ssh/planted'),
    chain: join(outside, 'file'),
    relative: '../home/.ssh/planted',
    dotted: join(home, 'Documents/../.ssh/planted'),
    'missing-folder': join(home, '.config/app'),
    repository: join(home, 'work/.git'),
    environment: join(home, 'work/.envrc'),
    state: join(home, '.browser-pact/token'),
  };
  for (const [name, target] of Object.entries(links)) symlinkSync(target, join(outside, name));
  for (const name of ['file', 'chain', 'relative', 'dotted', 'missing-folder', 'state']) {
    for (const mode of ['read', 'write'] as const) await refused(join(outside, name), mode);
  }
  for (const path of ['missing-folder/new', 'missing-folder/a/b/new', 'repository/hooks/new/file', 'environment']) {
    await refused(join(outside, path), 'write');
  }
  // A link in a parent folder, and one that is only reached through a missing name.
  await refused(`${outside}/missing-folder/../other`, 'write');
  symlinkSync(outside, join(home, 'Documents/elsewhere'));
  await refused(join(home, 'Documents/elsewhere/file'), 'write');
  // An ordinary place is still allowed, and the answer names it without the link.
  symlinkSync(join(home, 'Documents/new'), join(outside, 'ordinary'));
  assert.equal(await checkHostPath(join(outside, 'ordinary/cart.txt'), 'write'), join(home, 'Documents/new/cart.txt'));
  // Links that lead to each other lead nowhere.
  symlinkSync(join(outside, 'loop-b'), join(outside, 'loop-a'));
  symlinkSync(join(outside, 'loop-a'), join(outside, 'loop-b'));
  await refused(join(outside, 'loop-a/file'), 'write');
});

test('a folder that contains the home or the state folder cannot be read as a whole', async (t) => {
  const { home, outside } = fixture(t, ['Documents', '.config/app']);
  symlinkSync(home, join(outside, 'home'));
  symlinkSync(dirname(home), join(outside, 'parent'));
  process.env.BROWSER_PACT_HOME = join(outside, 'work/state');
  mkdirSync(process.env.BROWSER_PACT_HOME, { recursive: true });
  mkdirSync(join(outside, 'plain'));
  for (const allowPaths of [undefined, home]) {
    if (allowPaths) process.env.BROWSER_PACT_ALLOW_PATHS = allowPaths;
    for (const path of [home, `${home}/`, dirname(home), '/', outside, join(outside, 'work'), join(outside, 'home'), join(outside, 'parent')]) {
      await refused(path, 'read');
    }
  }
  await allowed(join(home, 'Documents'), 'read');
  await allowed(join(outside, 'plain'), 'read');
  // Saving a report into the home folder writes only its own files.
  await allowed(home, 'write');
});

test('a save makes missing folders and private files, and replaces a file only when asked', async (t) => {
  const { home, outside } = fixture(t, ['Documents']);
  symlinkSync(join(home, 'Documents/new'), join(outside, 'link'));
  await saveHostFile(join(outside, 'link/a/cart.txt'), 'first');
  const saved = join(home, 'Documents/new/a/cart.txt');
  assert.equal(readFileSync(saved, 'utf8'), 'first');
  assert.equal(statSync(saved).mode & 0o777, 0o600);
  assert.equal(statSync(dirname(saved)).mode & 0o777, 0o700);
  await assert.rejects(saveHostFile(saved, 'second'), { code: 'EEXIST' });
  assert.equal(readFileSync(saved, 'utf8'), 'first');
  writeFileSync(join(outside, 'source'), 'copy');
  await saveHostFile(saved, { file: join(outside, 'source') }, true);
  assert.equal(readFileSync(saved, 'utf8'), 'copy');
  // A download can be saved over itself.
  await saveHostFile(saved, { file: saved }, true);
  assert.equal(readFileSync(saved, 'utf8'), 'copy');
  await assert.rejects(saveHostFile(join(outside, 'not-made'), { file: join(outside, 'no-source') }), { code: 'ENOENT' });
  assert.equal(existsSync(join(outside, 'not-made')), false);
});

test('a save never writes through a link or a second name to a protected file', async (t) => {
  const { home, outside } = fixture(t, ['.ssh']);
  symlinkSync(join(home, '.ssh/planted'), join(outside, 'dangling'));
  symlinkSync(join(home, '.ssh'), join(outside, 'folder'));
  for (const path of ['dangling', 'folder/new', 'folder/missing/new']) {
    await assert.rejects(saveHostFile(join(outside, path), 'planted', true), { code: 'BAD_REQUEST' });
  }
  assert.deepEqual(readdirSync(join(home, '.ssh')), []);
  writeFileSync(join(home, '.ssh/key'), 'fixture');
  linkSync(join(home, '.ssh/key'), join(outside, 'second-name'));
  await assert.rejects(saveHostFile(join(outside, 'second-name'), 'planted', true), { code: 'BAD_REQUEST' });
  assert.equal(readFileSync(join(home, '.ssh/key'), 'utf8'), 'fixture');
});

test('a folder or file that is swapped for a link during a save does not lead it into a protected folder', { timeout: 60_000 }, async (t) => {
  const { home, outside } = fixture(t, ['.ssh']);
  const parent = join(outside, 'parent');
  const spare = join(outside, 'spare');
  const file = join(outside, 'file');
  let saving = true;
  let swaps = 0;
  // A save can make the folder again between two steps, so a step may find its name taken.
  const attempt = (step: () => void) => {
    try { step(); } catch (error) { assert.match(String((error as NodeJS.ErrnoException).code), /^(EEXIST|ENOENT|ELOOP)$/); }
  };
  const swapping = (async () => {
    while (saving) {
      attempt(() => mkdirSync(parent));
      attempt(() => writeFileSync(file, 'plain', { flag: 'wx' }));
      // Sometimes long enough for a whole save, sometimes in the middle of one.
      await delay(swaps % 12);
      swaps++;
      attempt(() => renameSync(parent, `${spare}-${swaps}`));
      attempt(() => symlinkSync(join(home, '.ssh'), parent));
      attempt(() => renameSync(file, `${file}-${swaps}`));
      attempt(() => symlinkSync(join(home, '.ssh/planted'), file));
      await new Promise(setImmediate);
      attempt(() => renameSync(parent, `${spare}-link-${swaps}`));
      attempt(() => renameSync(file, `${file}-link-${swaps}`));
    }
  })();
  let saved = 0;
  try {
    for (let round = 0; (round < 100 || saved < 5) && !t.signal.aborted; round++) {
      const results = await Promise.allSettled([
        saveHostFile(join(parent, `new-${round}`), 'planted'),
        saveHostFile(join(parent, `folder-${round}/new`), 'planted'),
        saveHostFile(file, 'planted', true),
      ]);
      saved += results.filter(({ status }) => status === 'fulfilled').length;
    }
  } finally {
    saving = false;
    await swapping;
  }
  assert.ok(swaps > 10, `${swaps} swaps`);
  assert.deepEqual(readdirSync(join(home, '.ssh')), []);
});

test('a protected folder is known by its identity when its path says nothing', async (t) => {
  const { home, outside } = fixture(t, ['.ssh', 'Library/Mail', '.browser-pact']);
  for (const [link, folder] of [['keys', '.ssh'], ['mail', 'Library'], ['state', '.browser-pact']]) {
    symlinkSync(join(home, folder), join(outside, link));
    // The folder of this file does not exist, so its path cannot be resolved and names no folder of the home.
    for (const mode of ['read', 'write'] as const) await refused(join(outside, link, 'missing/file'), mode);
  }
});

test('another name for a protected folder is known by its identity, also when the path is the folder itself', async (t) => {
  const { home, outside } = fixture(t, ['.ssh', 'Documents']);
  // Stands in for a bind mount, which only root can make: the folder reports the identity of another one.
  const { stat } = fsPromises;
  const aliases = new Map([['keys', '.ssh'], ['whole', '.'], ['papers', 'Documents']].map(([name, folder]) => [join(outside, name), join(home, folder)]));
  for (const alias of aliases.keys()) mkdirSync(alias);
  t.mock.method(fsPromises, 'stat', ((path: string, options: object) => stat(aliases.get(path) ?? path, options)) as typeof stat);
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  for (const mode of ['read', 'write'] as const) {
    await refused(join(outside, 'keys'), mode);
    await refused(join(outside, 'keys/new'), mode);
    await allowed(join(outside, 'papers'), mode);
  }
  await refused(join(outside, 'whole'), 'read');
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
