import {
  closeSync, constants, createWriteStream, fchmodSync, fstatSync, ftruncateSync, lstatSync, mkdirSync, openSync,
  realpathSync, statSync, unlinkSync,
} from 'node:fs';
import type { BigIntStats } from 'node:fs';
import { lstat, mkdir, open, realpath, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { resolveStateFolder } from '../shared/identity.ts';
import { fail } from './browser-driver.ts';
import { checkHostPath } from './evaluation-file.ts';

async function optionalFile(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
}

/** Holds a folder open, so that `within` works in this folder also after its path was given to another one. */
export function openFolder(folder: string, path = folder) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  const close = () => closeSync(fd);
  try {
    const { dev, ino } = fstatSync(fd, { bigint: true });
    const matches = (info: { dev: bigint; ino: bigint }) => info.dev === dev && info.ino === ino;
    if (process.platform === 'linux') {
      const anchor = `/proc/self/fd/${fd}/`;
      if (realpathSync(anchor) !== folder || !matches(lstatSync(anchor, { bigint: true }))) {
        fail('BAD_REQUEST', 'The folder changed while it was being opened.');
      }
      return { close, folder, within: <T>(operation: (base: string) => T) => operation(anchor) };
    }
    // On systems without traversable descriptor paths, the working directory pins the inode.
    // Keep this scope synchronous and verify it against the original descriptor before writing.
    function within<T>(operation: (base: string) => T) {
      const previous = process.cwd();
      process.chdir(folder);
      try {
        if (realpathSync('.') !== folder || !matches(statSync('.', { bigint: true }))) {
          fail('BAD_REQUEST', 'The folder changed while it was being opened.');
        }
        return operation('.');
      } finally {
        process.chdir(previous);
      }
    }
    within(() => undefined);
    return { close, folder, within };
  } catch (error) {
    close();
    throw error;
  }
}

/** Opens the folder an agent names for a save, after the host file rules, and makes the folders that are missing. */
export async function openHostFolder(path: string) {
  // Pin the existing ancestor, then create and open each missing directory through its parent.
  const missing: string[] = [];
  let base = await checkHostPath(path, 'write');
  while (!await optionalFile(base)) {
    missing.unshift(basename(base));
    base = dirname(base);
  }
  let pinned = openFolder(await realpath(base));
  try {
    await checkHostPath(pinned.folder, 'write');
    for (const name of missing) {
      const folder = join(pinned.folder, name);
      await checkHostPath(folder, 'write');
      const next = pinned.within((base) => {
        const child = join(base, name);
        try {
          mkdirSync(child, { mode: 0o700 });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        }
        return openFolder(folder, child);
      });
      pinned.close();
      pinned = next;
    }
    return pinned;
  } catch (error) {
    pinned.close();
    throw error;
  }
}

/** Opens a file to write it from the start. A file that is `source` itself keeps its content, and gives no descriptor. */
function openPrivateFile(path: string, overwrite: boolean, source?: BigIntStats) {
  const { O_WRONLY, O_CREAT, O_EXCL, O_NOFOLLOW, O_NONBLOCK } = constants;
  const fd = openSync(path, O_WRONLY | O_CREAT | O_NOFOLLOW | O_NONBLOCK | (overwrite ? 0 : O_EXCL), 0o600);
  try {
    const info = fstatSync(fd, { bigint: true });
    // A hard link can give a protected file a name outside every protected folder.
    if (!info.isFile() || info.nlink !== 1n) fail('BAD_REQUEST', 'Only a regular file with a single hard link can be replaced.');
    fchmodSync(fd, 0o600);
    if (source && info.dev === source.dev && info.ino === source.ino) {
      closeSync(fd);
      return;
    }
    ftruncateSync(fd);
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

/** Saves to a path an agent names, after the host file rules. Fails with EEXIST when the file is there, unless `overwrite`. */
export async function saveHostFile(path: string, source: string | Buffer | { file: string }, overwrite = false) {
  const target = await checkHostPath(path, 'write');
  const original = typeof source === 'object' && 'file' in source ? await open(source.file) : undefined;
  let folder: ReturnType<typeof openFolder> | undefined;
  try {
    const identity = await original?.stat({ bigint: true });
    folder = await openHostFolder(dirname(target));
    const name = basename(target);
    // The folder that was opened decides, not the one that was there at the first check.
    await checkHostPath(join(folder.folder, name), 'write');
    const fd = folder.within((base) => openPrivateFile(join(base, name), overwrite, identity));
    if (fd === undefined) return;
    try {
      await pipeline(original?.createReadStream({ autoClose: false }) ?? Readable.from([source]), createWriteStream('', { fd }));
    } catch (error) {
      if (!overwrite) folder.within((base) => unlinkSync(join(base, name)));
      throw error;
    }
  } finally {
    folder?.close();
    await original?.close();
  }
}

/** Saves to the captures folder, where the tools save when the agent names no path. */
export async function saveCapture(name: string, data: string | Buffer, home = resolveStateFolder(homedir(), process.env)) {
  const folder = join(home, 'captures');
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const path = join(folder, name);
  const file = await open(path, 'wx', 0o600);
  try {
    try {
      await file.chmod(0o600);
      await file.writeFile(data);
    } finally {
      await file.close();
    }
  } catch (error) {
    await unlink(path).catch(() => undefined);
    throw error;
  }
  return path;
}
