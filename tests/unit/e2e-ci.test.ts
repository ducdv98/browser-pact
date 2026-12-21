import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

const runner = fileURLToPath(new URL('../../scripts/e2e-ci.mjs', import.meta.url));

function fixture(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), 'e2e-ci-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, 'tests/e2e'), { recursive: true });
  mkdirSync(join(cwd, 'tests/unit'));
  const summary = join(cwd, 'summary.md');
  const logs = join(cwd, 'logs');
  const visits = join(cwd, 'visits');

  function addFile(name: string, body: string, suite = 'e2e') {
    writeFileSync(join(cwd, 'tests', suite, `${name}.test.ts`), `
      import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
      import { test } from 'node:test';
      appendFileSync('visits', ${JSON.stringify(name + '\n')});
      ${body}
    `);
  }

  function run(args: string[], env: NodeJS.ProcessEnv = {}) {
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env, E2E_TIMINGS: '{}', E2E_LOG_DIR: logs, GITHUB_STEP_SUMMARY: summary, ...env,
    };
    delete childEnv.NODE_TEST_CONTEXT;
    return spawnSync(process.execPath, [runner, ...args], {
      cwd, encoding: 'utf8', timeout: 30_000, env: childEnv,
    });
  }

  return { addFile, run, summary, visits, logs, cwd };
}

test('retries only the failing file and reports a passing retry as flaky', (t) => {
  const { addFile, run, summary, visits, logs } = fixture(t);
  addFile('clean', `test('passes', () => {});`);
  addFile('flaky', `test('passes on retry', () => {
    if (!existsSync('retried')) {
      writeFileSync('retried', '');
      throw new Error('failed on first attempt');
    }
  });`);

  const result = run(['--retry']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(readFileSync(visits, 'utf8'), 'clean\nflaky\nflaky\n');
  assert.match(result.stdout, /::warning::Flaky e2e file tests\/e2e\/flaky\.test\.ts/);
  assert.match(readFileSync(summary, 'utf8'), /Flaky[\s\S]+tests\/e2e\/flaky\.test\.ts/);
  const saved = globSync('flaky.test.ts/**/test.log', { cwd: logs });
  assert.equal(saved.length, 1);
  assert.match(readFileSync(join(logs, saved[0]), 'utf8'), /failed on first attempt/);
});

test('fails after two attempts, runs the remaining files and reports a skip reason', (t) => {
  const { addFile, run, visits } = fixture(t);
  addFile('broken', `test('fails', () => { throw new Error('still broken'); });`);
  addFile('skipped', `test('requires a window manager', { skip: 'No window manager in this fixture' }, () => {});`);

  const result = run(['--retry']);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(readFileSync(visits, 'utf8'), 'broken\nbroken\nskipped\n');
  assert.match(result.stdout, /No window manager in this fixture/);
  assert.doesNotMatch(result.stdout, /::warning::Flaky/);
});

test('never passes unit files to the retry runner and runs a selected local e2e file once', (t) => {
  const { addFile, run, visits } = fixture(t);
  addFile('unit', `test('fails', () => { throw new Error('unit failure'); });`, 'unit');
  addFile('broken', `test('fails', () => { throw new Error('e2e failure'); });`);
  addFile('other', `test('passes', () => {});`);

  const unit = run(['--retry', 'tests/unit/unit.test.ts']);
  assert.equal(unit.status, 1);
  assert.match(unit.stderr, /Unknown e2e file/);
  assert.equal(run(['broken.test.ts']).status, 1);
  assert.equal(readFileSync(visits, 'utf8'), 'broken\n');
});

test('runs the requested shard using past durations and records new measurements', (t) => {
  const { addFile, run, visits, cwd } = fixture(t);
  for (const file of ['a', 'b', 'c']) addFile(file, `test('passes', () => {});`);
  const result = run(['--shard', '2/2', '--write-timings', 'timings.json'], {
    E2E_TIMINGS: JSON.stringify({ 'tests/e2e/a.test.ts': 10, 'tests/e2e/b.test.ts': 6, 'tests/e2e/c.test.ts': 3 }),
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(readFileSync(visits, 'utf8'), 'b\nc\n');
  const timings = JSON.parse(readFileSync(join(cwd, 'timings.json'), 'utf8'));
  assert.deepEqual(Object.keys(timings), ['tests/e2e/b.test.ts', 'tests/e2e/c.test.ts']);
  assert.ok(Object.values(timings).every((ms) => typeof ms === 'number' && ms > 0));
});

test('an empty shard succeeds without running another shard’s files', (t) => {
  const { addFile, run, visits } = fixture(t);
  addFile('only', `test('passes', () => {});`);
  const result = run(['--shard', '3/3']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.throws(() => readFileSync(visits), { code: 'ENOENT' });
});

test('G0 mode checks required files even when they are absent and retries ordinary e2e files', (t) => {
  const { addFile, run, visits, logs } = fixture(t);
  addFile('isolation', `test('placeholder', () => {
    throw Object.assign(new Error('INTERNAL: Not implemented in this build.'), { placeholderReply: true });
  });`);
  addFile('smoke', `test('passes on retry', () => {
    if (!existsSync('retried')) {
      writeFileSync('retried', '');
      throw new Error('failed on first attempt');
    }
  });`);

  const result = run(['--g0', '--retry']);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /isolation\.test\.ts.+feature missing/);
  assert.equal(result.stdout.match(/close-space\.test\.ts.+harness error.+missing/g)?.length, 2);
  assert.match(result.stdout, /Flaky e2e file tests\/e2e\/smoke\.test\.ts/);
  assert.equal(readFileSync(visits, 'utf8'), 'isolation\nsmoke\nsmoke\n');
  const report = globSync('isolation.test.ts/**/test.log', { cwd: logs });
  assert.equal(report.length, 1);
  assert.match(readFileSync(join(logs, report[0]), 'utf8'), /feature missing/);
});

test('G0 reruns the gate once and reports a recovered file as flaky', (t) => {
  const { addFile, run, summary, visits, logs } = fixture(t);
  addFile('isolation', `test('checks space creation', () => {
    if (!existsSync('retried')) {
      writeFileSync('retried', '');
      throw Object.assign(new Error('Chrome setup failed on first attempt'), { name: 'HarnessError' });
    }
    throw Object.assign(new Error('INTERNAL: Not implemented in this build.'), { placeholderReply: true });
  });`);

  const result = run(['--g0', '--retry', 'isolation.test.ts']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(readFileSync(visits, 'utf8'), 'isolation\nisolation\n');
  assert.match(result.stdout, /harness error.+Chrome setup failed on first attempt/);
  assert.match(result.stdout, /feature missing/);
  assert.match(result.stdout, /::warning::Flaky e2e file tests\/e2e\/isolation\.test\.ts/);
  assert.match(readFileSync(summary, 'utf8'), /Flaky.+tests\/e2e\/isolation\.test\.ts/);
  const reports = globSync('isolation.test.ts/**/test.log', { cwd: logs });
  assert.equal(reports.length, 2);
  const output = reports.map((file) => readFileSync(join(logs, file), 'utf8')).join('\n');
  assert.match(output, /harness error.+Chrome setup failed on first attempt/);
  assert.match(output, /feature missing/);
});

test('G0 still fails when the retry encounters a harness error', (t) => {
  const { addFile, run, summary, visits } = fixture(t);
  addFile('isolation', `test('checks space creation', () => {
    throw Object.assign(new Error('Chrome setup still failed'), { name: 'HarnessError' });
  });`);

  const result = run(['--g0', '--retry', 'isolation.test.ts']);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(readFileSync(visits, 'utf8'), 'isolation\nisolation\n');
  assert.equal(result.stdout.match(/harness error.+Chrome setup still failed/g)?.length, 2);
  assert.doesNotMatch(result.stdout, /::warning::Flaky/);
  assert.throws(() => readFileSync(summary), { code: 'ENOENT' });
});

test('G3 e2e retry treats missing features as failures and keeps the classification', (t) => {
  const { addFile, run, visits } = fixture(t);
  addFile('overview', `test('Overview is absent', () => {
    throw Object.assign(new Error('INTERNAL: Not implemented in this build.'), { missingFeature: 'Overview page' });
  });`);
  addFile('unrelated', `test('outside the gate', () => {});`);
  const result = run(['--g3', '--retry']);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(readFileSync(visits, 'utf8'), 'overview\noverview\n');
  assert.equal(result.stdout.match(/Overview is absent.+feature missing/g)?.length, 2);
  assert.match(result.stdout, /harness-smoke\.test\.ts.+harness error.+missing/);
  assert.doesNotMatch(result.stdout, /unrelated\.test\.ts/);
});

test('G4 e2e retries include G1–G3 and classify G4 placeholders, while G3 excludes G4', (t) => {
  const { addFile, run, visits } = fixture(t);
  for (const name of ['isolation', 'preview-capture', 'overview', 'harness-smoke']) {
    addFile(name, `test('passes', () => {});`);
  }
  addFile('panel', `test('panel absent', () => {
    throw Object.assign(new Error('INTERNAL: Not implemented in this build.'), { missingFeature: 'Side panel' });
  });`);

  const previous = run(['--g3']);
  assert.doesNotMatch(previous.stdout, /panel\.test\.ts/);
  const current = run(['--g4', '--retry']);
  assert.equal(current.status, 1, current.stdout + current.stderr);
  assert.equal(current.stdout.match(/panel absent.+feature missing/g)?.length, 2);
  for (const file of ['isolation', 'preview-capture', 'overview', 'harness-smoke']) {
    assert.match(current.stdout, new RegExp(`Running tests/e2e/${file}\\.test\\.ts`));
  }
  assert.equal(readFileSync(visits, 'utf8').match(/^panel$/gm)?.length, 2);

  const planned = run(['--g0', 'panel.test.ts']);
  assert.equal(planned.status, 0, planned.stdout + planned.stderr);
  assert.match(planned.stdout, /panel absent.+feature missing/);
});
