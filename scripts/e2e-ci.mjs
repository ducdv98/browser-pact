import { spawnSync } from 'node:child_process';
import {
  appendFileSync, closeSync, globSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { shardFiles } from './e2e-shard.mjs';
import { g1E2eFiles, harnessSmokeFile } from './g1-files.ts';
import { g2E2eFiles } from './g2-files.ts';
import { g3E2eFiles } from './g3-files.ts';
import { g4E2eFiles } from './g4-files.ts';
import { g5E2eFiles } from './g5-files.ts';

const classifiedFiles = new Set([...g1E2eFiles, ...g2E2eFiles, ...g3E2eFiles, ...g4E2eFiles, ...g5E2eFiles]);

const gate = fileURLToPath(new URL('./check-g0.ts', import.meta.url));

/** @param {string} file @param {'g0' | 'strict' | undefined} check */
function runFile(file, check) {
  console.log(`Running ${file}`);
  const env = { ...process.env };
  let log;
  let logDir;
  let fd;
  if (env.E2E_LOG_DIR) {
    const parent = join(env.E2E_LOG_DIR, basename(file));
    mkdirSync(parent, { recursive: true });
    logDir = mkdtempSync(join(parent, 'attempt-'));
    env.E2E_LOG_DIR = logDir;
    log = join(logDir, 'test.log');
    fd = openSync(log, 'w');
  }

  const args = check === 'strict' ? [gate, '--e2e-file', file] : [check === 'g0' ? gate : '--test', file];
  const result = spawnSync(process.execPath, args, {
    env,
    stdio: fd === undefined ? 'inherit' : ['inherit', fd, fd],
  });
  if (fd !== undefined) closeSync(fd);
  if (log) process.stdout.write(readFileSync(log));
  if (result.error) console.error(result.error);
  if (result.signal) console.error(`${file} was killed by ${result.signal}`);
  if (result.status === 0 && logDir && check !== 'g0') rmSync(logDir, { recursive: true });
  return result.status === 0;
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    g0: { type: 'boolean', default: false },
    g1: { type: 'boolean', default: false },
    g2: { type: 'boolean', default: false },
    g3: { type: 'boolean', default: false },
    g4: { type: 'boolean', default: false },
    g5: { type: 'boolean', default: false },
    retry: { type: 'boolean' },
    shard: { type: 'string', default: '1/1' },
    'write-timings': { type: 'string' },
  },
});
const shard = /^(\d+)\/(\d+)$/.exec(values.shard);
const index = Number(shard?.[1]);
const count = Number(shard?.[2]);
if (!Number.isSafeInteger(index) || !Number.isSafeInteger(count) || index < 1 || index > count) {
  throw new Error('--shard must specify a 1-based index and count, such as 1/3');
}
const selectedGates = /** @type {const} */ (['g1', 'g2', 'g3', 'g4', 'g5']).filter((name) => values[name]);
const selectedGate = selectedGates[0];
if (selectedGates.length > 1) throw new Error('Choose one gate');
if (selectedGate && (values.g0 || positionals.length || count !== 1)) {
  throw new Error(`--${selectedGate} always runs its full e2e set and the harness smoke test`);
}
const gateFiles = {
  g1: [...g1E2eFiles, harnessSmokeFile],
  g2: [...g1E2eFiles, ...g2E2eFiles, harnessSmokeFile],
  g3: [...g1E2eFiles, ...g2E2eFiles, ...g3E2eFiles, harnessSmokeFile],
  g4: [...g1E2eFiles, ...g2E2eFiles, ...g3E2eFiles, ...g4E2eFiles, harnessSmokeFile],
  g5: [...classifiedFiles, harnessSmokeFile],
};
const available = selectedGate ? gateFiles[selectedGate] : globSync('tests/e2e/*.test.ts');
if (values.g0) {
  for (const file of classifiedFiles) {
    if (!available.includes(file)) available.push(file);
  }
}
const files = positionals.length ? [...new Set(positionals.map((name) => {
  const file = available.find((path) => basename(path) === name || resolve(path) === resolve(name));
  if (!file) throw new Error(`Unknown e2e file: ${name}`);
  return file;
}))] : available;
if (!files.length) throw new Error('No e2e files found');

const timings = JSON.parse(process.env.E2E_TIMINGS ?? '{}');
if (!timings || typeof timings !== 'object' || Array.isArray(timings)) {
  throw new Error('E2E_TIMINGS must be a JSON object keyed by e2e file path');
}
const chosen = shardFiles(files, count, timings)[index - 1];
console.log(`E2E shard ${index}/${count} has ${chosen.length} file(s)`);
/** @type {Record<string, number>} */
const measured = {};
for (const file of chosen) {
  const check = selectedGate ? 'strict' : values.g0 && classifiedFiles.has(file) ? 'g0' : undefined;
  let start = performance.now();
  if (runFile(file, check)) {
    measured[file] = Math.ceil(performance.now() - start);
    continue;
  }
  start = performance.now();
  if (values.retry && runFile(file, check)) {
    measured[file] = Math.ceil(performance.now() - start);
    const escaped = file.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
    console.log(`::warning::Flaky e2e file ${escaped} passed on retry`);
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- Flaky e2e file \`${file}\` passed on retry.\n`);
    }
  } else {
    process.exitCode = 1;
  }
}
if (values['write-timings']) {
  writeFileSync(values['write-timings'], JSON.stringify(measured) + '\n');
}
