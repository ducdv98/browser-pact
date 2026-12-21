import { constants } from 'node:fs';
import { open, readdir, realpath, stat } from 'node:fs/promises';
import type { BigIntStats } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, extname, isAbsolute, join, relative, sep } from 'node:path';
import { resolveStateFolder } from '../shared/identity.ts';
import { ProtocolFailure } from '../shared/protocol-error.ts';

const maximumBytes = 1024 * 1024;
const readableState = ['reports', 'recordings', 'captures'];
const readableLibrary = ['Mobile Documents', 'CloudStorage'];

function badFile(message: string): never {
  throw new ProtocolFailure({ code: 'BAD_REQUEST', message });
}

function relativePath(folder: string, path: string) {
  return process.platform === 'darwin' ? relative(folder.toLowerCase(), path.toLowerCase()) : relative(folder, path);
}

function within(folder: string, path: string) {
  const difference = relativePath(folder, path);
  return difference === '' || (difference !== '..' && !difference.startsWith(`..${sep}`) && !isAbsolute(difference));
}

function withinChild(folder: string, path: string, children: string[]) {
  return children.some((name) => within(join(folder, name), path));
}

function blocked(path: string, home: string, state: string, allowed: string[]) {
  if (within(state, path)) return !withinChild(state, path, readableState);
  if (!within(home, path) || allowed.some((folder) => within(folder, path))) return false;
  const library = join(home, 'Library');
  return relativePath(home, path).split(sep)[0].startsWith('.')
    || (within(library, path) && !withinChild(library, path, readableLibrary));
}

function identity(info: BigIntStats) {
  return `${info.dev}:${info.ino}`;
}

async function directoryIdentities(paths: string[]) {
  const entries = await Promise.all(paths.map(async (path) => {
    const info = await stat(path, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    });
    return info?.isDirectory() ? identity(info) : undefined;
  }));
  return new Set(entries.filter((entry) => entry !== undefined));
}

async function blockedByIdentity(path: string, home: string, state: string, allowed: string[], write = false) {
  const hidden = (await readdir(home)).filter((name) => name.startsWith('.'));
  const library = join(home, 'Library');
  const ancestors = [];
  for (let folder = dirname(path); ; folder = dirname(folder)) {
    ancestors.push(folder);
    if (folder === dirname(folder)) break;
  }
  const [parents, stateRoot, stateReads, homeRoots, homeReads, libraryRoot] = await Promise.all([
    directoryIdentities(ancestors),
    directoryIdentities([state]),
    directoryIdentities(readableState.map((name) => join(state, name))),
    directoryIdentities(hidden.map((name) => join(home, name))),
    directoryIdentities(allowed),
    directoryIdentities([library]),
  ]);
  const matches = (roots: Set<string>) => [...roots].some((root) => parents.has(root));
  if (matches(stateRoot)) return write || !matches(stateReads);
  if (matches(homeReads)) return false;
  if (matches(homeRoots)) return true;
  if (!matches(libraryRoot)) return false;
  const libraryReads = await directoryIdentities(readableLibrary.map((name) => join(library, name)));
  return !matches(libraryReads);
}

export async function readEvaluationFile(path: string) {
  if (!isAbsolute(path) || !['.js', '.mjs', '.cjs'].includes(extname(path))) {
    badFile('Pass an absolute path to a .js, .mjs or .cjs file.');
  }
  const home = homedir();
  const state = resolveStateFolder(home, process.env);
  const canonical = (value: string) => realpath(value).catch(() => value);
  const [resolved, realHome, realState, allowed] = await Promise.all([
    realpath(path).catch(() => badFile('Could not read the evaluation file. Check the path.')),
    canonical(home), canonical(state),
    Promise.all((process.env.BROWSER_PACT_ALLOW_PATHS ?? '').split(delimiter).filter(isAbsolute).map(canonical)),
  ]);
  if (blocked(path, home, state, allowed) || blocked(resolved, realHome, realState, allowed)) {
    badFile('The evaluation file is in a protected folder.');
  }
  const expected = await stat(resolved, { bigint: true }).catch(() => badFile('Could not verify the evaluation file.'));
  const file = await open(resolved, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW).catch(() => badFile('Could not read the evaluation file. Check the path.'));
  try {
    const opened = await file.stat({ bigint: true });
    if (!opened.isFile() || opened.size > maximumBytes) badFile('The evaluation file must be a regular file of at most 1 MB.');
    const protectedFolder = await blockedByIdentity(resolved, realHome, realState, allowed)
      .catch(() => badFile('Could not verify the evaluation file’s folder.'));
    if (protectedFolder) badFile('The evaluation file is in a protected folder.');
    const current = await stat(resolved, { bigint: true }).catch(() => badFile('Could not verify the evaluation file.'));
    if (identity(opened) !== identity(expected) || identity(opened) !== identity(current)) {
      badFile('The evaluation file changed while it was being opened.');
    }
    // A hard link can give a protected file a name outside every protected folder.
    if (opened.nlink !== 1n || current.nlink !== 1n) badFile('The evaluation file must have a single hard link.');
    const bytes = Buffer.alloc(maximumBytes + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await file.read(bytes, length, bytes.length - length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > maximumBytes) badFile('The evaluation file must be at most 1 MB.');
    return bytes.toString('utf8', 0, length);
  } finally {
    await file.close();
  }
}

/** The host file rules for a path an agent names, for reading (upload) or writing (saves). */
export async function checkHostPath(path: string, mode: 'read' | 'write') {
  if (!isAbsolute(path)) badFile('Pass absolute paths.');
  const home = homedir();
  const state = resolveStateFolder(home, process.env);
  const canonical = (value: string) => realpath(value).catch(() => value);
  const [realHome, realState, allowed] = await Promise.all([
    canonical(home), canonical(state),
    Promise.all((process.env.BROWSER_PACT_ALLOW_PATHS ?? '').split(delimiter).filter(isAbsolute).map(canonical)),
  ]);
  // A file that does not exist yet is checked through the folder that will hold it.
  const resolved = await realpath(path).catch(async () => join(await canonical(dirname(path)), path.slice(dirname(path).length + 1)));
  if (blocked(path, home, state, allowed) || blocked(resolved, realHome, realState, allowed)
      || await blockedByIdentity(resolved, realHome, realState, allowed, mode === 'write').catch(() => true)) {
    badFile('That path is in a protected folder.');
  }
  if (mode === 'write') {
    if (within(realState, resolved) || within(state, path)) badFile('Nothing may be written to the state folder.');
    for (const [base, value] of [[realHome, resolved], [home, path]] as const) {
      if (within(base, value) && relativePath(base, value).split(sep).some((part) => part.startsWith('.') && part !== '.' && part !== '..')) {
        badFile('Writing into a folder or file whose name starts with a dot is refused.');
      }
    }
  }
  return resolved;
}
