import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { privateWords } from '../../scripts/evidence.ts';
import { parseEvidence, requirementFailures } from '../../scripts/g6-checks.ts';

async function runBenchmark(...args: string[]) {
  const command = spawn(process.execPath, [fileURLToPath(new URL('../../bench/run.ts', import.meta.url)), ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const [output, errors, [status]] = await Promise.all([text(command.stdout), text(command.stderr), once(command, 'close')]);
  return { output, errors, status };
}

// Speed is not judged here: a missed target still ends in valid evidence.
test('a short benchmark run measures every target and writes valid evidence', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'benchmark-'));
  try {
    const { output, errors, status } = await runBenchmark('--short', '--out', directory);
    assert.deepEqual(await readdir(directory), ['benchmark-scripted.json'], output + errors);
    const written = JSON.parse(await readFile(join(directory, 'benchmark-scripted.json'), 'utf8'));
    const { evidence, refused } = parseEvidence('benchmark-scripted', written, privateWords());
    assert.ok(evidence, refused);
    const { measurements, verdict, commit, platform, browserVersion } = evidence;
    assert.deepEqual(Object.fromEntries(Object.entries(measurements).map(([name, value]) =>
      [name, typeof value === 'object' && value.median > 0 && value.samples])), {
      overheadMs: 2, clickMs: 10, navigatingClickMs: 10, waitMs: 2, snapshotMs: 2, typeMs: 2, screenshotMs: 2, taskMs: 1,
    });
    assert.match(commit, /^[0-9a-f]{40}/);
    assert.equal(platform.node, process.version);
    assert.match(browserVersion, /\d+\.\d+\.\d+\.\d+/);
    const missed = requirementFailures('benchmark-scripted', measurements);
    assert.deepEqual([verdict, status], missed.length ? ['fail', 1] : ['pass', 0], output + errors);
    for (const failure of missed) assert.ok(output.includes(failure), output);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('a short run cannot write into the evidence of the gate', async () => {
  for (const out of [[], ['--out', 'evidence']]) {
    const { errors, status } = await runBenchmark('--short', ...out);
    assert.equal(status, 2);
    assert.match(errors, /--short needs --out/);
  }
});
