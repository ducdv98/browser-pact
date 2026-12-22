import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname, release, userInfo } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { parseEvidence, requirementFailures } from './g6-checks.ts';
import type { Evidence, Measurements } from './g6-checks.ts';

const notCode = /^(?:evidence|docs|site|\.scratch)\/|^[^/]+\.md$/;

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/** Whether shipped or test code in the working tree differs from a commit. An unknown commit differs. */
export function codeChanged(commit: string, cwd = process.cwd()) {
  try {
    const root = git(cwd, 'rev-parse', '--show-toplevel').trim();
    const changed = git(root, 'diff', '--name-only', '--no-renames', '-z', commit, '--') +
      git(root, 'ls-files', '--others', '--exclude-standard', '-z');
    return changed.split('\0').some((file) => file && !notCode.test(file));
  } catch {
    return true;
  }
}

/** Names of this account and machine. Names that every machine of a kind shares say nothing. */
export function privateWords(cwd = process.cwd()) {
  const words = [userInfo().username, hostname(), hostname().replace(/\..*$/, '')];
  for (const key of ['user.name', 'user.email']) {
    try {
      words.push(git(cwd, 'config', key).trim());
    } catch { /* Git has no such setting here. */ }
  }
  const shared = /^(?:.{0,2}|ubuntu|runner|root|admin|user|localhost|macos|linux|chrome|claude)$/i;
  return words.filter((word) => !shared.test(word));
}

function osName() {
  if (process.platform === 'darwin') {
    return `macOS ${execFileSync('sw_vers', ['-productVersion'], { encoding: 'utf8' }).trim()}`;
  }
  try {
    const name = /^PRETTY_NAME="?([^"\n]+)/m.exec(readFileSync('/etc/os-release', 'utf8'))?.[1];
    if (name) return name;
  } catch { /* Some systems do not have this file. */ }
  return `${process.platform} ${release()}`;
}

export function currentPlatform(env = process.env): Evidence['platform'] {
  const hosted = env.RUNNER_ENVIRONMENT === 'github-hosted' && env.ImageOS;
  return {
    os: osName(), arch: process.arch, node: process.version,
    machine: hosted ? `github-hosted ${env.ImageOS} ${process.arch}` : 'other',
  };
}

/**
 * Writes evidence/<item>.json and returns its path. Commit, date and platform are filled in.
 * Throws, and writes nothing, for malformed or private data and for a pass that misses a target.
 * A result from another machine or platform is written, but the gate does not accept it.
 */
export function recordEvidence(result: {
  item: string;
  verdict: 'pass' | 'fail';
  browserVersion: string;
  measurements: Measurements;
  /** A link to the hosted run or release, or the command that made the result. */
  source: string;
}, { cwd = process.cwd(), directory = join(cwd, 'evidence'), commit }: {
  cwd?: string;
  directory?: string;
  /** The commit that was tested, when it is not the checkout. */
  commit?: string;
} = {}) {
  const head = git(cwd, 'rev-parse', '--verify', `${commit ?? 'HEAD'}^{commit}`).trim();
  const evidence = {
    item: result.item,
    verdict: result.verdict,
    commit: commit === undefined && codeChanged(head, cwd) ? `${head}-dirty` : head,
    date: new Date().toISOString(),
    platform: currentPlatform(),
    browserVersion: result.browserVersion,
    measurements: result.measurements,
    source: result.source,
  };
  const { refused } = parseEvidence(result.item, evidence, privateWords(cwd));
  if (refused) throw new Error(`Evidence ${refused}`);
  const failures = requirementFailures(result.item, result.measurements);
  if (result.verdict === 'pass' && failures.length) throw new Error(`Not a pass: ${failures.join('; ')}`);
  mkdirSync(directory, { recursive: true });
  const file = join(directory, `${result.item}.json`);
  writeFileSync(file, `${JSON.stringify(evidence, null, 2)}\n`);
  return file;
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      item: { type: 'string' }, verdict: { type: 'string' }, browser: { type: 'string' },
      source: { type: 'string' }, commit: { type: 'string' }, measure: { type: 'string', multiple: true, default: [] },
    },
  });
  const { item, verdict, browser, source, commit, measure } = values;
  if (!item || !browser || !source || (verdict !== 'pass' && verdict !== 'fail')) {
    console.error('Usage: npm run evidence -- --item ID --verdict pass|fail --browser VERSION --source TEXT ' +
      '[--commit REF] [--measure NAME=VALUE]...');
    process.exit(2);
  }
  const measurements = Object.fromEntries(measure.map((text) => {
    const [, name, value] = /^([^=]+)=(.+)$/.exec(text) ?? [];
    if (!name) throw new Error('--measure takes NAME=VALUE');
    return [name, /^\d+(\.\d+)?$/.test(value) ? Number(value) : value];
  }));
  try {
    console.log(recordEvidence({ item, verdict, browserVersion: browser, measurements, source }, { commit }));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
