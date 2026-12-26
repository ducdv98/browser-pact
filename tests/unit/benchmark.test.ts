import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { compareRuns } from '../../bench/compare-runs.ts';
import { createCheckpointRecord, quizQuestions, startQuizSite } from '../../bench/quiz-site.ts';
import { summarize } from '../../bench/statistics.ts';
import { benchmarkMachine, evidenceChecks } from '../../scripts/g6-checks.ts';
import type { Evidence } from '../../scripts/g6-checks.ts';
import { PINNED_CHROME_VERSION } from '../../shared/chrome-version.ts';

const answers = ['a', 'b', 'c'];

test('the median, spread and sample count leave out the warm-up samples', () => {
  assert.deepEqual(summarize([900, 800, 5, 1, 3, 2, 4], 2), { median: 3, spread: 2, samples: 5 });
  assert.deepEqual(summarize([900, 4, 1, 3, 2], 1), { median: 2.5, spread: 1.5, samples: 4 });
  assert.deepEqual(summarize([7], 0), { median: 7, spread: 0, samples: 1 });
});

test('one slow sample moves neither the median nor the spread much', () => {
  assert.deepEqual(summarize([1, 2, 3, 4, 5000], 0), { median: 3, spread: 2, samples: 5 });
});

test('a figure is rounded up to a microsecond, so rounding never hides a miss', () => {
  assert.equal(summarize([0.60001], 0).median, 0.601);
  assert.equal(summarize([0.6], 0).median, 0.6);
});

test('statistics without a sample left are refused', () => {
  assert.throws(() => summarize([], 0), /sample/);
  assert.throws(() => summarize([1, 2], 2), /sample/);
});

test('right answers in order reach every checkpoint', () => {
  const record = createCheckpointRecord(answers);
  assert.deepEqual([record.round, record.finished, record.reached], [1, false, []]);
  assert.deepEqual(answers.map((answer, index) => record.answer(index + 1, answer)), ['reached', 'reached', 'reached']);
  assert.deepEqual([record.finished, record.reached], [true, [1, 2, 3]]);
});

test('a repeated answer changes nothing: the first one stands', () => {
  const record = createCheckpointRecord(answers);
  record.answer(1, 'a');
  assert.equal(record.answer(1, 'a'), 'ignored');
  assert.equal(record.answer(1, 'wrong'), 'ignored');
  assert.deepEqual([record.round, record.reached], [2, [1]]);
  assert.equal(record.answer(2, 'wrong'), 'missed');
  assert.equal(record.answer(2, 'b'), 'ignored');
  assert.equal(record.answer(3, 'c'), 'reached');
  assert.deepEqual([record.finished, record.reached], [true, [1, 3]]);
  assert.equal(record.answer(3, 'c'), 'ignored');
  assert.deepEqual(record.reached, [1, 3]);
});

test('an answer to a later round, or to no round, does not count', () => {
  const record = createCheckpointRecord(answers);
  for (const round of [3, 2, 0, -1, 4, 1.5, NaN]) assert.equal(record.answer(round, answers[round - 1] ?? 'a'), 'ignored');
  assert.deepEqual([record.round, record.reached], [1, []]);
  assert.equal(record.answer(1, 'a'), 'reached');
  assert.equal(record.answer(2, 'b'), 'reached');
  assert.deepEqual(record.reached, [1, 2]);
});

async function quiz(t: TestContext) {
  const site = await startQuizSite();
  t.after(() => site.stop());
  const run = site.newRun();
  const post = (round: number, choice?: string) => fetch(`${run.url}round/${round}`, {
    method: 'POST', redirect: 'manual', body: new URLSearchParams(choice === undefined ? {} : { choice }),
  });
  return { site, run, post };
}

test('the quiz site judges ten rounds on the server and names no right answer', async (t) => {
  const { run, post } = await quiz(t);
  assert.equal(quizQuestions.length, 10);
  assert.match(await fetch(run.url).then((page) => page.text()), /href="round\/1"/);
  for (const [index, { question, choices, answer }] of quizQuestions.entries()) {
    assert.ok(choices.includes(answer));
    const page = await fetch(`${run.url}round/${index + 1}`).then((response) => response.text());
    assert.ok(page.includes(question));
    for (const choice of choices) assert.equal(page.split(`value="${choice}"`).length, 2, choice);
    // The choices are alike but for their text, so the page does not give the right one away.
    const labels = choices.map((choice) => page.split('\n').find((line) => line.includes(`value="${choice}"`))!.replaceAll(choice, ''));
    assert.equal(new Set(labels).size, 1);
    const reply = await post(index + 1, answer);
    assert.equal(reply.status, 303);
    assert.equal(new URL(reply.headers.get('location')!, reply.url).href, `${run.url}${index === 9 ? 'result' : `round/${index + 2}`}`);
  }
  assert.deepEqual([run.record.finished, run.record.reached], [true, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]]);
  assert.match(await fetch(`${run.url}result`).then((page) => page.text()), /10 of 10/);
});

test('the quiz site sends repeated and out-of-order answers back to the open round', async (t) => {
  const { run, post } = await quiz(t);
  const next = async (round: number, choice?: string) => {
    const reply = await post(round, choice);
    return reply.headers.get('location') ?? reply.status;
  };
  assert.equal(await next(5, quizQuestions[4].answer), '1');
  assert.equal(await next(1, quizQuestions[0].answer), '2');
  assert.equal(await next(1, quizQuestions[0].answer), '2');
  assert.equal(await next(2), 400);
  assert.equal(await next(2, 'not a choice'), 400);
  assert.deepEqual([run.record.round, run.record.reached], [2, [1]]);
});

test('every run has its own record, and other addresses do not exist', async (t) => {
  const { site, run, post } = await quiz(t);
  await post(1, quizQuestions[0].answer);
  const second = site.newRun();
  assert.notEqual(second.url, run.url);
  assert.deepEqual([run.record.reached, second.record.reached], [[1], []]);
  const { origin } = new URL(run.url);
  for (const path of ['/', '/9/', '/1/round/0', '/1/round/11', '/1/record']) assert.equal((await fetch(origin + path)).status, 404, path);
  assert.equal((await fetch(`${origin}/practice`)).status, 200);
});

const { targets } = evidenceChecks.get('benchmark-scripted')!;
const measures = Object.keys(targets!);

/** Evidence of three hosted runs in which every median is 100 ms. */
function threeRuns(): Evidence[] {
  return [1, 2, 3].map((id) => ({
    item: 'benchmark-scripted', verdict: 'fail', commit: 'a'.repeat(40), date: '2026-12-23T10:00:00.000Z',
    platform: { os: 'Ubuntu 24.04.3 LTS', arch: 'x64', node: 'v24.15.0', machine: benchmarkMachine },
    browserVersion: `Chrome/${PINNED_CHROME_VERSION}`,
    measurements: Object.fromEntries(measures.map((name) => [name, { median: 100, spread: 50, samples: 50 }])),
    source: `https://github.com/example/browser-pact/actions/runs/${id}`,
  }));
}
const setMedians = (runs: Evidence[], name: string, medians: number[]) => {
  for (const [index, median] of medians.entries()) runs[index].measurements[name] = { median, spread: 50, samples: 50 };
};

test('medians of three runs agree up to 10% above the smallest, in any order', () => {
  const runs = threeRuns();
  assert.deepEqual(compareRuns(runs).map(({ name, percent, steady }) => [name, percent, steady]), measures.map((name) => [name, 0, true]));
  const click = () => compareRuns(runs).find(({ name }) => name === 'clickMs')!;
  for (const medians of [[100, 110, 105], [110, 105, 100], [0.1, 0.11, 0.1], [0.57, 0.627, 0.6]]) {
    setMedians(runs, 'clickMs', medians);
    assert.equal(click().steady, true, medians.join());
  }
  for (const medians of [[100, 110.001, 105], [105, 100, 110.001], [0.57, 0.628, 0.6], [100, 91, 90], [1, 1.05, 1.1004]]) {
    setMedians(runs, 'clickMs', medians);
    assert.equal(click().steady, false, medians.join());
    assert.equal(compareRuns(runs).filter(({ steady }) => !steady).length, 1);
  }
  setMedians(runs, 'clickMs', [100, 125, 110]);
  assert.deepEqual(click(), { name: 'clickMs', medians: [100, 125, 110], percent: 25, steady: false });
});

test('only three different runs of one commit on the benchmark machine can be compared', () => {
  assert.throws(() => compareRuns(threeRuns().slice(1)), /three runs/);
  assert.throws(() => compareRuns([...threeRuns(), threeRuns()[0]]), /three runs/);
  const refused = (change: (run: Evidence) => void, reason: RegExp) => {
    const runs = threeRuns();
    change(runs[2]);
    assert.throws(() => compareRuns(runs), reason);
  };
  refused((run) => { run.source = 'https://github.com/example/browser-pact/actions/runs/1'; }, /same run/);
  refused((run) => { run.commit = 'b'.repeat(40); }, /different commits/);
  refused((run) => { run.platform.machine = 'other'; }, /machine is other/);
  refused((run) => { run.browserVersion = 'Chrome/1.2.3.4'; }, /pinned Chrome/);
  refused((run) => { delete run.measurements.waitMs; }, /waitMs/);
  refused((run) => { run.measurements.waitMs = 5; }, /waitMs/);
  refused((run) => { run.item = 'benchmark-agent'; }, /benchmark-scripted/);
  const dirty = threeRuns();
  for (const run of dirty) run.commit += '-dirty';
  assert.throws(() => compareRuns(dirty), /uncommitted/);
});

test('the compare command reports differences and exits 0 for comparable runs', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'compare-runs-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const script = fileURLToPath(new URL('../../bench/compare-runs.ts', import.meta.url));
  const compare = (runs: object[]) => {
    const folders = runs.map((run, index) => {
      const folder = join(directory, String(index + 1));
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, 'benchmark-scripted.json'), JSON.stringify(run));
      return folder;
    });
    const { status, stdout, stderr } = spawnSync(process.execPath, [script, ...folders], { encoding: 'utf8' });
    return { status, output: stdout + stderr };
  };
  const runs = threeRuns();
  const steady = compare(runs);
  assert.equal(steady.status, 0, steady.output);
  assert.match(steady.output, /Steady/);
  assert.match(steady.output, /runs\/2 missed: .*clickMs is 100, over its limit of 72/);
  setMedians(runs, 'taskMs', [100, 100, 111]);
  const unsteady = compare(runs);
  assert.equal(unsteady.status, 0, unsteady.output);
  assert.match(unsteady.output, /taskMs.*11%/);
  assert.match(unsteady.output, /Unsteady: taskMs differ by more than 10%/);
  assert.equal(compare(runs.slice(1)).status, 2);
  assert.equal(compare([runs[0], runs[1], { ...runs[2], note: 'extra' }]).status, 2);
  compare(threeRuns());
  const repeated = join(directory, '3', 'benchmark-scripted.json');
  writeFileSync(repeated, readFileSync(repeated, 'utf8').replace('{', '{"verdict":"pass",'));
  const refused = spawnSync(process.execPath, [script, ...['1', '2', '3'].map((name) => join(directory, name))], { encoding: 'utf8' });
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /repeated fields/);
});

const workflow = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');

/** Runs the workflow's own planning step and returns its output. */
function planned(t: TestContext, env: NodeJS.ProcessEnv, timings: Record<string, number>[] = []) {
  const directory = mkdtempSync(join(tmpdir(), 'ci-plan-'));
  timings.forEach((part, index) => writeFileSync(join(directory, `e2e-timings-${index + 1}.json`), JSON.stringify(part)));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const script = /<<'NODE'\n([^]*?)\n {10}NODE\n/.exec(workflow)![1];
  const output = join(directory, 'output');
  const { status, stderr } = spawnSync(process.execPath, ['--input-type=module', '-'], {
    input: script, encoding: 'utf8',
    env: { FULL_CI: 'false', NIGHTLY_CI: 'false', BENCHMARK: 'false', ...env, RUNNER_TEMP: directory, GITHUB_OUTPUT: output },
  });
  assert.equal(status, 0, stderr);
  return readFileSync(output, 'utf8');
}

const plannedJobs = (t: TestContext, env: NodeJS.ProcessEnv) =>
  JSON.parse(/^matrix=(.+)$/m.exec(planned(t, env))![1]).include as Record<string, unknown>[];

test('the plan joins the durations that the parts of the last nightly run measured', (t) => {
  const timings = (parts: Record<string, number>[]) => JSON.parse(/^timings=(.+)$/m.exec(planned(t, {}, parts))![1]);
  assert.deepEqual(timings([]), {});
  assert.deepEqual(timings([{ a: 1 }, { b: 2 }, { c: 3 }]), { a: 1, b: 2, c: 3 });
});

test('a benchmark dispatch plans one headless job with the pinned Chrome on the benchmark machine', (t) => {
  assert.deepEqual(plannedJobs(t, { FULL_CI: 'true', BENCHMARK: 'true' }), [
    { id: 'benchmark', os: 'ubuntu-24.04', display: 'headless', browser: 'pinned', index: 1, count: 1 },
  ]);
});

test('every part of a platform is planned once, and one job checks the gates', (t) => {
  for (const env of [{}, { FULL_CI: 'true', NIGHTLY_CI: 'true' }]) {
    const jobs = plannedJobs(t, env) as { id: string; index: number; count: number }[];
    for (const id of new Set(jobs.map((job) => job.id))) {
      const parts = jobs.filter((job) => job.id === id);
      assert.deepEqual(parts.map(({ index }) => index), Array.from({ length: parts[0].count }, (_, index) => index + 1), id);
    }
    assert.equal(jobs.filter(({ id }) => id === 'gates').length, 1);
    // The nightly run measures the files in as many parts as the planning step reads.
    const measured = jobs.filter(({ id }) => id === 'linux-chrome-stable');
    if ('NIGHTLY_CI' in env) assert.deepEqual(measured.map(({ index }) => index), [...workflow.matchAll(/name: Restore the last nightly timings of part (\d)/g)].map(([, part]) => Number(part)));
  }
});

test('a pull request, a nightly run and an ordinary dispatch plan no benchmark', (t) => {
  for (const env of [{}, { FULL_CI: 'true' }, { FULL_CI: 'true', NIGHTLY_CI: 'true' }]) {
    const jobs = plannedJobs(t, env);
    assert.ok(jobs.length > 1);
    assert.deepEqual(jobs.filter(({ id }) => id === 'benchmark'), []);
  }
});

test('only the benchmark choice of a manual dispatch starts the benchmark, and it runs no tests', () => {
  // Events without inputs leave inputs.run empty, and a dispatch without a choice is ordinary CI.
  assert.match(workflow, /^ {2}workflow_dispatch:\n {4}inputs:\n {6}run:\n(?: {8}.+\n)* {8}type: choice\n {8}options: \[ci, benchmark\]\n {8}default: ci\n/m);
  assert.match(workflow, /^ {10}BENCHMARK: \$\{\{ inputs\.run == 'benchmark' \}\}$/m);
  assert.match(workflow, /^run-name: \$\{\{ inputs\.run == 'benchmark' && 'Scripted benchmark' \|\| '' \}\}$/m);
  // Runs in one concurrency group could cancel each other.
  assert.doesNotMatch(workflow, /concurrency:/);
  const check = /^ {2}check:\n {4}if: (.+)$/m.exec(workflow)![1];
  assert.match(check, /^inputs\.run != 'benchmark' && \(.+\)$/);

  const step = (name: string) => workflow.split(/^ {6}- /m).find((text) => text.startsWith(`name: ${name}\n`)) ?? assert.fail(name);
  assert.match(step('Run e2e files'), /^ {8}if: matrix\.id != 'benchmark' && matrix\.id != 'gates'$/m);
  // This runs only after the e2e step, which a benchmark skips, and the check of all gates only in its own job.
  assert.match(step('Check G1 with e2e retries'), /if: .*steps\.run\.outcome != 'skipped'/);
  assert.match(step('Check G5 with G1 to G4 and e2e retries'), /^ {8}if: matrix\.id == 'gates'$/m);
  const benchmark = step('Run the scripted benchmark');
  assert.match(benchmark, /^ {8}if: matrix\.id == 'benchmark'$/m);
  assert.match(benchmark, /e2e-display\.sh "\$E2E_DISPLAY_MODE" npm run benchmark -- --out "\$RUNNER_TEMP\/benchmark"$/m);
  assert.doesNotMatch(benchmark, /continue-on-error|\|\| true|--short/);
  // A missed target fails the step before, and its evidence is still needed. The file comes from outside the
  // checkout, so that a benchmark that crashed never uploads evidence committed earlier.
  const upload = step('Upload benchmark evidence');
  assert.match(upload, /^ {8}if: \$\{\{ !cancelled\(\) && matrix\.id == 'benchmark' \}\}$/m);
  assert.match(step('Upload failed e2e attempts'), /if: .*\(steps\.run\.outcome != 'skipped' \|\| matrix\.id == 'benchmark' \|\| matrix\.id == 'gates'\)/);
  assert.match(upload, /path: \$\{\{ runner\.temp \}\}\/benchmark\/benchmark-scripted\.json\n {10}if-no-files-found: error/);
});
