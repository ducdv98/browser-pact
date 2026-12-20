import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { PINNED_CHROME_VERSION } from '../shared/chrome-version.ts';

const minimumMajor = 125;
const versionPattern = /^\d+\.\d+\.\d+\.\d+$/;
const methodPattern = /^[A-Z][A-Za-z0-9]*\.[a-z][A-Za-z0-9]*$/;
const protocolFiles = ['browser_protocol.json', 'js_protocol.json'];
const defaultOutput = fileURLToPath(new URL('../extension/src/background/cdp-known-methods.ts', import.meta.url));
const cacheDirectory = fileURLToPath(new URL('../.scratch/cdp-protocol-cache/', import.meta.url));
const chromeBuilds = 'https://googlechromelabs.github.io/chrome-for-testing/known-good-versions.json';
const protocolHistory = 'https://github.com/ChromeDevTools/devtools-protocol.git';

/** @param {string} version */
function versionParts(version) {
  if (!versionPattern.test(version)) throw new Error(`Invalid Chrome version: ${version}`);
  return version.split('.').map(Number);
}

/** @param {string} left @param {string} right */
function compareVersions(left, right) {
  const other = versionParts(right);
  return versionParts(left).reduce((order, part, index) => order || part - other[index], 0);
}

/** @param {string} directory @param {string} version */
async function fixtureProtocols(directory, version) {
  const entries = await readdir(directory, { withFileTypes: true });
  const versions = entries.filter((entry) => entry.isDirectory() && versionPattern.test(entry.name))
    .map((entry) => entry.name)
    .filter((candidate) => versionParts(candidate)[0] >= minimumMajor && compareVersions(candidate, version) <= 0);
  if (!versions.includes(version)) throw new Error(`No protocol fixtures for Chrome ${version} in ${directory}`);
  return versions.flatMap((candidate) => protocolFiles.map((file) => join(directory, candidate, file)));
}

/** @param {string} json @param {string} file */
function readMethods(json, file) {
  const protocol = JSON.parse(json);
  if (!Array.isArray(protocol?.domains)) throw new Error(`Missing protocol domains in ${file}`);

  /** @type {string[]} */
  const methods = [];
  for (const domain of protocol.domains) {
    if (typeof domain?.domain !== 'string' || (domain.commands !== undefined && !Array.isArray(domain.commands))) {
      throw new Error(`Invalid protocol domain in ${file}`);
    }
    for (const command of domain.commands ?? []) {
      const method = `${domain.domain}.${command?.name}`;
      if (typeof command?.name !== 'string' || !methodPattern.test(method)) {
        throw new Error(`Invalid protocol command ${method} in ${file}`);
      }
      methods.push(method);
    }
  }
  return methods;
}

/** @param {string} path @param {string} contents */
async function writeAtomically(path, contents) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(temporary, contents);
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

/** @param {string} version @returns {Promise<{ first: number, last: number }>} */
async function chromeRevisionRange(version) {
  const path = join(cacheDirectory, `${minimumMajor}-${version}.json`);
  const cached = await readPrevious(path);
  if (cached) return JSON.parse(cached);

  const response = await fetch(chromeBuilds, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`Could not fetch Chrome versions (HTTP ${response.status})`);
  /** @type {{ versions: { version: string, revision: string }[] }} */
  const { versions } = await response.json();
  const first = Math.min(...versions.filter((build) => versionParts(build.version)[0] === minimumMajor)
    .map((build) => Number(build.revision)));
  const last = Number(versions.find((build) => build.version === version)?.revision);
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || last < first) {
    throw new Error(`Could not resolve the Chrome revision range from ${minimumMajor} to ${version}`);
  }
  const range = { first, last };
  await writeAtomically(path, JSON.stringify(range));
  return range;
}

/** @param {string[]} args */
function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 120_000 });
}

/** @param {string} repository */
function protocolRevisions(repository) {
  const log = git(['-C', repository, 'log', '--format=%H %s', '--all']);
  return [...log.matchAll(/^([0-9a-f]{40}) Roll protocol to r(\d+)$/gm)]
    .map(([, commit, revision]) => ({ commit, revision: Number(revision) }))
    .sort((left, right) => left.revision - right.revision);
}

/** @param {string} version */
async function downloadMethods(version) {
  const { first, last } = await chromeRevisionRange(version);
  const repository = join(cacheDirectory, 'protocol.git');
  if (!await readPrevious(join(repository, 'HEAD'))) {
    await mkdir(cacheDirectory, { recursive: true });
    git(['clone', '--quiet', '--bare', '--single-branch', protocolHistory, repository]);
  }
  let revisions = protocolRevisions(repository);
  if ((revisions.at(-1)?.revision ?? 0) < last) {
    git(['-C', repository, 'fetch', '--quiet', 'origin', '+HEAD:refs/heads/protocol-history']);
    revisions = protocolRevisions(repository);
  }
  if ((revisions.at(-1)?.revision ?? 0) < last) {
    throw new Error(`The published CDP snapshot history has not reached Chrome ${version} (revision ${last})`);
  }

  // The first Chrome build can fall between protocol snapshots. Use the snapshot in effect at that build.
  const start = revisions.findLastIndex(({ revision }) => revision <= first);
  if (start < 0) throw new Error(`No CDP protocol snapshot for Chrome ${minimumMajor} (revision ${first})`);
  const methods = new Set();
  for (const { commit, revision } of revisions.slice(start)) {
    if (revision > last) break;
    for (const file of protocolFiles) {
      const json = git(['-C', repository, 'show', `${commit}:json/${file}`]);
      for (const method of readMethods(json, `${revision}/${file}`)) methods.add(method);
    }
  }
  return methods;
}

/** @param {string[]} methods */
function render(methods) {
  const entries = methods.map((method) => `  '${method}',\n`).join('');
  return `// Generated by scripts/cdp-protocol-diff.mjs --history. Do not edit.\n` +
    `export const CDP_KNOWN_METHODS: ReadonlySet<string> = new Set([\n${entries}]);\n`;
}

/** @param {string} source */
function methodsInModule(source) {
  return new Set([...source.matchAll(/^  '([^']+)',$/gm)]
    .map(([, method]) => method)
    .filter((method) => methodPattern.test(method)));
}

/** @param {string} path */
async function readPrevious(path) {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return '';
    throw error;
  }
}

/** @param {Set<string>} previous @param {Set<string>} current */
function reportChanges(previous, current) {
  const added = [...current].filter((method) => !previous.has(method));
  const removed = [...previous].filter((method) => !current.has(method)).sort();
  console.log([`Added (${added.length})`, ...added.map((method) => `+ ${method}`),
    `Removed (${removed.length})`, ...removed.map((method) => `- ${method}`)].join('\n'));
}

async function main() {
  const { values } = parseArgs({ options: {
    history: { type: 'boolean' },
    check: { type: 'boolean' },
    'check-fresh': { type: 'boolean' },
    'chrome-version': { type: 'string', default: PINNED_CHROME_VERSION },
    'protocol-dir': { type: 'string' },
    output: { type: 'string', default: defaultOutput },
  } });

  const previous = await readPrevious(values.output);
  const previousMethods = methodsInModule(previous);
  if (values.check) {
    if (!previousMethods.size || render([...previousMethods].sort()) !== previous) {
      throw new Error(`Invalid or unsorted CDP known-methods module: ${values.output}`);
    }
    return;
  }

  if (!values.history) throw new Error('Expected --history or --check');
  const version = values['chrome-version'];
  versionParts(version);
  let methods;
  if (values['protocol-dir']) {
    const files = await fixtureProtocols(values['protocol-dir'], version);
    const revisions = await Promise.all(files.map(async (file) => readMethods(await readFile(file, 'utf8'), file)));
    methods = new Set(revisions.flat());
  } else {
    methods = await downloadMethods(version);
  }
  if (!methods.size) throw new Error('No CDP commands found');
  const sorted = new Set([...methods].sort());
  const generated = render([...sorted]);
  reportChanges(previousMethods, sorted);
  if (previous === generated) return;
  if (values['check-fresh']) throw new Error('The CDP known-methods module is stale. Run npm run generate:cdp-known-methods.');
  await writeAtomically(values.output, generated);
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
