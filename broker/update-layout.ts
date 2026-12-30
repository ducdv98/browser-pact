import { randomBytes } from 'node:crypto';
import {
  chmod, lstat, mkdir, open, readFile, readlink, rename as renameFile, rm, symlink, writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export const MANAGED_MARKER = '.browser-pact-managed';
type Rename = (from: string, to: string) => Promise<void>;

const isCode = (error: unknown, code: string) => (error as NodeJS.ErrnoException | undefined)?.code === code;

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return isCode(error, 'EPERM');
  }
}

// The installer and the updater take this lock so neither changes the layout while the other does.
export async function acquireUpdateLock(home: string, options: { waitMs?: number } = {}) {
  await mkdir(home, { recursive: true, mode: 0o700 });
  const path = join(home, 'update.lock');
  const deadline = Date.now() + (options.waitMs ?? 60_000);
  for (;;) {
    try {
      const handle = await open(path, 'wx', 0o600);
      await handle.writeFile(String(process.pid));
      await handle.close();
      return async () => { await rm(path, { force: true }); };
    } catch (error) {
      if (!isCode(error, 'EEXIST')) throw error;
    }
    const owner = Number.parseInt(await readFile(path, 'utf8').catch(() => ''), 10);
    if (Number.isInteger(owner) && !alive(owner)) {
      await rm(path, { force: true });
      continue;
    }
    if (Date.now() > deadline) throw new Error('Another install or update holds the update lock; try again shortly.');
    await delay(25);
  }
}

export type FileMap = ReadonlyMap<string, Buffer>;

async function writeFiles(directory: string, files: FileMap) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  for (const [path, bytes] of files) {
    const target = join(directory, path);
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    await writeFile(target, bytes, { mode: 0o600 });
  }
}

const suffix = () => randomBytes(6).toString('hex');

// Unpack into a temporary folder and rename it into place, so a crash never leaves a version
// that looks complete but is not.
export async function unpackVersion(
  home: string, version: string, files: FileMap, options: { rename?: Rename } = {},
) {
  const move = options.rename ?? renameFile;
  const versions = join(home, 'versions');
  const target = join(versions, version);
  const temporary = join(versions, `.unpack-${suffix()}`);
  try {
    await writeFiles(temporary, new Map([...files, [MANAGED_MARKER, Buffer.alloc(0)]]));
    await rm(target, { recursive: true, force: true });
    await move(temporary, target);
  } catch (error) {
    await rm(temporary, { recursive: true, force: true });
    throw error;
  }
}

/** The folders that the browsers load the extension from: Chrome's, and Firefox's. */
export const EXTENSION_FOLDERS = ['extension', 'extension-firefox'] as const;

// An extension folder keeps its path so the browser keeps its loaded copy.
export async function replaceExtensionFolder(home: string, version: string, files: FileMap, layout = 'release') {
  for (const folder of EXTENSION_FOLDERS) {
    const prefix = `${folder}/`;
    const own = new Map<string, Buffer>();
    for (const [path, bytes] of files) if (path.startsWith(prefix)) own.set(path.slice(prefix.length), bytes);
    // A version from before browser-pact supported Firefox has no extension for it.
    if (folder === 'extension-firefox' && !own.size) continue;
    own.set('release.json', Buffer.from(JSON.stringify({ version, layout }) + '\n'));
    const target = join(home, folder);
    const fresh = join(home, `.${folder}-${suffix()}`);
    const old = join(home, `.${folder}-old-${suffix()}`);
    try {
      await writeFiles(fresh, own);
      const existing = await lstat(target).then(() => true, () => false);
      if (existing) await renameFile(target, old);
      await renameFile(fresh, target);
    } catch (error) {
      await rm(fresh, { recursive: true, force: true });
      throw error;
    }
    await rm(old, { recursive: true, force: true });
  }
}

export async function switchCurrent(home: string, version: string) {
  const temporary = join(home, `.current-${suffix()}`);
  await symlink(`versions/${version}`, temporary);
  await renameFile(temporary, join(home, 'current'));
}

export async function currentVersion(home: string) {
  const link = await readlink(join(home, 'current')).catch(() => undefined);
  return link?.match(/^versions\/(\d+\.\d+\.\d+)$/)?.[1];
}

export async function writeDurable(path: string, text: string, mode = 0o600) {
  const temporary = `${path}.${suffix()}`;
  const handle = await open(temporary, 'w', mode);
  try {
    await handle.writeFile(text);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await renameFile(temporary, path);
  await chmod(path, mode);
}
