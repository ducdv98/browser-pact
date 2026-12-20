import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, extname, isAbsolute, relative, sep } from 'node:path';
import { resolveStateFolder } from '../shared/identity.ts';
import { ProtocolFailure } from '../shared/protocol-error.ts';

const maximumBytes = 1024 * 1024;

function badFile(message: string): never {
  throw new ProtocolFailure({ code: 'BAD_REQUEST', message });
}

function within(folder: string, path: string) {
  const difference = relative(folder, path);
  return difference === '' || (difference !== '..' && !difference.startsWith(`..${sep}`) && !isAbsolute(difference));
}

function blocked(path: string, home: string, state: string, allowed: string[]) {
  if (within(state, path)) {
    return !['reports', 'recordings', 'captures'].includes(relative(state, path).split(sep)[0]);
  }
  if (!within(home, path) || allowed.some((folder) => within(folder, path))) return false;
  const [first, second] = relative(home, path).split(sep);
  return first.startsWith('.') || (first === 'Library' && second !== 'Mobile Documents');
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
  const file = await open(resolved, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW).catch(() => badFile('Could not read the evaluation file. Check the path.'));
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > maximumBytes) badFile('The evaluation file must be a regular file of at most 1 MB.');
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
