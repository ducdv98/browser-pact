import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PINNED_CHROME_VERSION } from '../../shared/chrome-version.ts';
import { currentPlatform, recordEvidence } from '../../scripts/evidence.ts';
import {
  benchmarkMachine, e2ePlatforms, evidenceChecks, gateItems, judge, requirementFailures,
} from '../../scripts/g6-checks.ts';
import type { Evidence, HostedRun } from '../../scripts/g6-checks.ts';

const commit = 'a'.repeat(40);
const other = 'b'.repeat(40);
const isolation = 'input-isolation {"personClicks":10001,"personEventsLanded":0,"agentKeys":60,"agentKeysLanded":60}';

function hostedRun(): HostedRun {
  const names = [
    'typecheck (ubuntu-24.04)', 'typecheck (macos-15)', 'test (ubuntu-24.04)', 'test (macos-15)',
    ...e2ePlatforms.flatMap((id) => [`E2E (${id}, 1/2)`, `E2E (${id}, 2/2)`]), 'E2E (gates, 1/1)',
  ];
  return {
    url: 'https://github.com/example/browser-pact/actions/runs/1', commit, conclusion: 'success',
    jobs: names.map((name) => ({ name, conclusion: 'success' })),
    log: e2ePlatforms.map((id) => `E2E (${id}, 1/2)\tRun e2e files\t2026-12-22T10:00:00Z ℹ ${isolation}`).join('\n'),
  };
}

function evidenceFor(item: string): Evidence {
  const check = evidenceChecks.get(item)!;
  const measured = Object.entries(check.targets ?? {}).map(([name, target]) =>
    [name, { median: target, spread: 1, samples: 20 }]);
  return {
    item, verdict: 'pass', commit, date: '2026-12-22T10:00:00.000Z',
    platform: {
      os: check.os === 'macOS' ? 'macOS 15.2' : 'Ubuntu 24.04.3 LTS', arch: 'x64', node: 'v24.15.0',
      machine: check.benchmark ? benchmarkMachine : 'other',
    },
    browserVersion: `Google Chrome for Testing ${PINNED_CHROME_VERSION}`,
    measurements: { result: 'pass', ...Object.fromEntries(measured), ...check.exact },
    source: 'https://github.com/example/browser-pact/actions/runs/2',
  };
}

function gate() {
  const evidence = new Map([...evidenceChecks.keys()].map((item) => [item, evidenceFor(item)]));
  const input = { run: hostedRun() as HostedRun | { unreadable: string }, sameCode: new Set([commit]), privateWords: [] as string[] };
  const items = () => judge({
    ...input, files: [...evidence].map(([item, value]) => ({ name: `${item}.json`, text: JSON.stringify(value) })),
  });
  const check = (id: string) => items().flatMap(({ checks }) => checks).find((found) => found.id === id)!;
  return { evidence, input, items, check };
}

test('every item passes with passing evidence and a green hosted run', () => {
  const { items, check } = gate();
  assert.deepEqual(items().filter(({ verdict }) => verdict !== 'pass'), []);
  assert.match(check('input-isolation').detail, /macos: 0 of 10001 Person clicks landed, 60 of 60 Agent keys landed/);
  assert.match(check('unit-tests').evidence, /actions\/runs\/1$/);
  assert.match(check('gnome-session').evidence, /evidence\/gnome-session\.json/);
});

test('the gate lists the PRD acceptance checklist', () => {
  const prd = readFileSync(new URL('../../docs/PRD.md', import.meta.url), 'utf8');
  const section = prd.split('## Acceptance criteria and scope')[1].split('**Out of scope')[0];
  const lines = [...section.matchAll(/^- \[[ x]\] (.+)$/gm)].map(([, line]) => line.replace(/^All \d+ /, 'All '));
  assert.deepEqual(lines.map((line, index) => line.startsWith(gateItems[index].title)), lines.map(() => true));
  assert.equal(gateItems.length, lines.length + 1, 'The last item holds the Phase 6 checks outside the PRD list');
});

test('missing, failing and malformed evidence do not pass', () => {
  const { evidence, items, check, input } = gate();
  evidence.delete('install-macos');
  evidence.get('release-update')!.verdict = 'fail';
  evidence.get('manual-control')!.measurements['Take over'] = 'fail';
  Object.assign(evidence.get('manual-site')!, { note: 'extra' });
  assert.equal(check('install-macos').verdict, 'missing');
  assert.equal(check('release-update').verdict, 'fail');
  assert.match(check('manual-control').detail, /Take over/);
  assert.match(check('manual-site').detail, /malformed/);
  assert.deepEqual(items().map(({ verdict }) => verdict), ['pass', 'pass', 'pass', 'pass', 'fail', 'missing', 'fail']);

  evidence.get('manual-overview-dock')!.measurements = {};
  assert.match(check('manual-overview-dock').detail, /nothing is measured/);

  const repeated = JSON.stringify(evidenceFor('manual-site')).replace('{', '{"source":"/home/sam",');
  for (const text of [repeated, '{', 'null', '[]', '{}', JSON.stringify({ ...evidenceFor('manual-site'), date: 'today' })]) {
    const result = judge({ ...input, files: [{ name: 'manual-site.json', text }] });
    assert.equal(result.at(-1)!.checks.find(({ id }) => id === 'manual-site')!.verdict, 'fail', text);
  }
});

test('evidence in a file that names no check fails the gate', () => {
  const { evidence, check } = gate();
  evidence.set('benchmrk', evidenceFor('benchmark-agent'));
  assert.equal(check('benchmrk').verdict, 'fail');
  evidence.set('manual-site', evidenceFor('manual-control'));
  assert.equal(check('manual-site').verdict, 'fail');
});

test('results for other code are stale, and so are results from uncommitted code', () => {
  const { evidence, input, check, items } = gate();
  evidence.get('gnome-session')!.commit = other;
  evidence.get('manual-site')!.commit = `${commit}-dirty`;
  assert.equal(check('gnome-session').verdict, 'stale');
  assert.equal(check('manual-site').verdict, 'stale');
  (input.run as HostedRun).commit = other;
  assert.deepEqual(items().map(({ verdict }) => verdict), ['stale', 'stale', 'stale', 'pass', 'pass', 'pass', 'stale']);
  input.sameCode.add(other);
  assert.equal(check('gnome-session').verdict, 'pass');
  assert.equal(check('unit-tests').verdict, 'pass');
});

test('evidence from the wrong machine or platform fails', () => {
  const { evidence, check } = gate();
  evidence.get('benchmark-scripted')!.platform.machine = 'other';
  evidence.get('benchmark-agent')!.platform.machine = 'github-hosted ubuntu24 arm64';
  evidence.get('install-macos')!.platform.os = 'Ubuntu 24.04.3 LTS';
  for (const id of ['benchmark-scripted', 'benchmark-agent', 'install-macos']) assert.equal(check(id).verdict, 'fail');
  evidence.set('benchmark-agent', { ...evidenceFor('benchmark-agent'), browserVersion: 'Brave Browser 159.1.101.67' });
  assert.match(check('benchmark-agent').detail, /pinned Chrome/);
});

test('only a GitHub-hosted ubuntu-24.04 x86_64 runner names itself the benchmark machine', () => {
  const machine = (env: NodeJS.ProcessEnv) => currentPlatform(env).machine.replace(process.arch, 'x64');
  assert.equal(machine({ RUNNER_ENVIRONMENT: 'github-hosted', ImageOS: 'ubuntu24' }), benchmarkMachine);
  assert.equal(currentPlatform({ RUNNER_ENVIRONMENT: 'github-hosted', ImageOS: 'ubuntu24' }).machine.endsWith(process.arch), true);
  for (const env of [
    {}, { ImageOS: 'ubuntu24' }, { RUNNER_ENVIRONMENT: 'self-hosted', ImageOS: 'ubuntu24' },
    { RUNNER_ENVIRONMENT: 'github-hosted', ImageOS: 'ubuntu22' }, { RUNNER_ENVIRONMENT: 'github-hosted', ImageOS: 'macos15' },
  ]) assert.notEqual(machine(env), benchmarkMachine, JSON.stringify(env));
});

test('the one table of targets holds the figures of the Technical specification, a range as its upper bound', () => {
  const specification = readFileSync(new URL('../../docs/Technical specification.md', import.meta.url), 'utf8');
  const section = specification.split('### Performance targets')[1].split('\n### ')[0];
  const rows = new Map([...section.matchAll(/^\| (.+?) \| (.+?) \|$/gm)].map(([, measure, target]) => [measure, target]));
  /** The upper bounds in ms of one row, which may hold several measures. */
  const bounds = (measure: string) => {
    const [, figures, unit] = /^(?:about )?([\d.–/ ]+) (ms|s)\b/.exec(rows.get(measure) ?? '') ?? assert.fail(measure);
    return figures.split(' / ').map((figure) => Number(figure.split('–').at(-1)) * (unit === 's' ? 1000 : 1));
  };
  const [overheadMs] = bounds('Overhead per tool call (MCP server → extension → back)');
  const [clickMs, navigatingClickMs, waitMs] = bounds('Click / navigating click / wait');
  const [snapshotMs, typeMs, screenshotMs] = bounds('Snapshot / type / screenshot');
  const [taskMs] = bounds('Scripted task, 10 rounds (median)');
  const [wallTimeMs] = bounds('Real agent end to end');
  assert.deepEqual(evidenceChecks.get('benchmark-scripted')!.targets, {
    overheadMs, clickMs, navigatingClickMs, waitMs, snapshotMs, typeMs, screenshotMs, taskMs,
  });
  assert.deepEqual(evidenceChecks.get('benchmark-agent')!.targets, { wallTimeMs });
});

test('a measure at its limit passes and one just over it fails', () => {
  const limits = {
    overheadMs: 0.6, clickMs: 30, navigatingClickMs: 68.4, waitMs: 87.6,
    snapshotMs: 14.4, typeMs: 25.2, screenshotMs: 90, taskMs: 1740,
  };
  const { evidence, check } = gate();
  const measurements = evidence.get('benchmark-scripted')!.measurements;
  for (const [name, median] of Object.entries(limits)) measurements[name] = { median, spread: 0, samples: 5 };
  assert.equal(check('benchmark-scripted').verdict, 'pass');
  for (const [name, limit] of Object.entries(limits)) {
    measurements[name] = { median: limit + 0.001, spread: 0, samples: 5 };
    assert.match(check('benchmark-scripted').detail, new RegExp(name));
    assert.equal(check('benchmark-scripted').verdict, 'fail');
    measurements[name] = { median: 0.001, spread: 0, samples: 5 };
  }
  assert.equal(check('benchmark-scripted').verdict, 'pass');
  delete measurements.clickMs;
  assert.match(check('benchmark-scripted').detail, /clickMs is not measured/);
  measurements.clickMs = 1;
  assert.match(check('benchmark-scripted').detail, /clickMs needs a median, spread and sample count/);

  assert.deepEqual(requirementFailures('benchmark-agent', { wallTimeMs: 67_200, checkpoints: 10 }), []);
  assert.equal(requirementFailures('benchmark-agent', { wallTimeMs: 67_201, checkpoints: 9 }).length, 2);
});

test('an unreadable hosted run, job or log counts as missing', () => {
  const { input, items, check } = gate();
  const run = input.run as HostedRun;
  run.log = undefined;
  assert.equal(check('unit-tests').verdict, 'pass');
  assert.equal(check('input-isolation').verdict, 'missing');
  run.jobs = run.jobs.filter(({ name }) => !['test (macos-15)', 'E2E (macos-brave, 2/2)'].includes(name));
  assert.equal(check('unit-tests').verdict, 'missing');
  assert.equal(check('e2e-tests').verdict, 'missing');
  const other = hostedRun();
  other.jobs = other.jobs.filter(({ name }) => name !== 'E2E (gates, 1/1)');
  input.run = other;
  assert.equal(check('ci-matrix').verdict, 'missing', 'The checks of G1 to G5 have a job of their own');
  input.run = { unreadable: 'gh failed' };
  for (const id of ['unit-tests', 'e2e-tests', 'input-isolation', 'ci-matrix']) {
    assert.equal(check(id).verdict, 'missing');
    assert.match(check(id).detail, /gh failed/);
  }
  assert.equal(items()[0].verdict, 'missing');
});

test('a hosted job that did not succeed fails its item', () => {
  for (const conclusion of ['failure', 'cancelled', 'skipped', '']) {
    const { input, check } = gate();
    const run = input.run as HostedRun;
    run.jobs.find(({ name }) => name === 'E2E (macos, 1/2)')!.conclusion = conclusion;
    assert.equal(check('e2e-tests').verdict, 'fail', conclusion);
    assert.equal(check('input-isolation').verdict, 'fail', conclusion);
    assert.equal(check('ci-matrix').verdict, 'fail', conclusion);
    assert.equal(check('unit-tests').verdict, 'pass');
  }
});

test('input isolation needs good counts from every platform and every attempt', () => {
  const bad = [
    ['"personClicks":10001', '"personClicks":10000'],
    ['"personEventsLanded":0', '"personEventsLanded":1'],
    ['"agentKeysLanded":60', '"agentKeysLanded":59'],
    ['"agentKeys":60', '"agentKeys":59'],
  ];
  for (const [from, to] of bad) {
    const { input, check } = gate();
    const run = input.run as HostedRun;
    // A failed first attempt counts, although the retry of the file passed.
    run.log = `E2E (macos, 1/2)\tRun\t${isolation.replace(from, to)}\n${run.log}`;
    assert.equal(check('input-isolation').verdict, 'fail', to);
  }
  const { input, check } = gate();
  const run = input.run as HostedRun;
  run.log = run.log!.split('\n').filter((line) => !line.includes('(macos,')).join('\n');
  assert.equal(check('input-isolation').verdict, 'missing');
  assert.match(check('input-isolation').detail, /macos: no counts/);
});

const privateTexts = [
  'log in /home/sam/x', 'log in /Users/sam/x', 'C:\\Users\\sam', 'sam@example.org', 'by Sam Doe', 'on sam-laptop.local',
  `ghp_${'a1'.repeat(18)}`, `sk-ant-${'x1'.repeat(12)}`, '0123456789abcdef'.repeat(4),
  'https://shop.example/orders/1', 'https://github.com/a/b/releases/Sam-order', '<h1>Orders</h1>',
];

test('evidence with private data is refused without repeating it', () => {
  for (const text of privateTexts) {
    const { evidence, input, check } = gate();
    input.privateWords = ['Sam Doe', 'sam-laptop.local'];
    evidence.get('manual-site')!.measurements.note = text;
    const { verdict, detail } = check('manual-site');
    assert.equal(verdict, 'fail', text);
    assert.match(detail, /private data/);
    assert.ok(!detail.includes(text));
  }
});

function repository(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), 'check-g6-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const write = (file: string, text: string) => {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), text);
  };
  const save = (file: string, text: string) => {
    write(file, text);
    git('add', '.');
    git('commit', '-qm', file);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q');
  git('config', 'user.name', 'Sam Doe');
  git('config', 'user.email', 'sam@example.org');
  return { cwd, git, write, save };
}

const result = {
  item: 'gnome-session', verdict: 'pass', browserVersion: 'Chrome 159.0.1.2',
  measurements: { 'focus kept': 'pass' }, source: 'manual run',
} as const;

test('recordEvidence writes a file that the gate accepts', (t) => {
  const { cwd, save, write } = repository(t);
  const head = save('shared/code.ts', '1');
  const file = recordEvidence(result, { cwd });
  assert.equal(file, join(cwd, 'evidence/gnome-session.json'));
  const text = readFileSync(file, 'utf8');
  assert.equal(JSON.parse(text).commit, head);
  const items = judge({ run: { unreadable: '' }, sameCode: new Set([head]), privateWords: [], files: [{ name: 'gnome-session.json', text }] });
  const found = items.at(-1)!.checks.find(({ id }) => id === 'gnome-session')!;
  assert.equal(found.verdict, process.platform === 'linux' ? 'pass' : 'fail');

  write('shared/code.ts', '2');
  assert.equal(JSON.parse(readFileSync(recordEvidence(result, { cwd }), 'utf8')).commit, `${head}-dirty`);
});

test('recordEvidence refuses private data, unknown items and a pass with a failed point', (t) => {
  const { cwd, save } = repository(t);
  save('shared/code.ts', '1');
  // This account and machine have other names than the fixture's.
  for (const note of privateTexts.filter((text) => !text.includes('laptop'))) {
    assert.throws(() => recordEvidence({ ...result, measurements: { note } }, { cwd }), /private data/, note);
  }
  assert.throws(() => recordEvidence({ ...result, item: 'gnome' }, { cwd }), /names no check/);
  assert.throws(() => recordEvidence({ ...result, measurements: { focus: 'fail' } }, { cwd }), /focus/);
});

test('the evidence command records a result made by hand', (t) => {
  const { cwd, git, save } = repository(t);
  save('shared/code.ts', '1');
  git('tag', 'v0.9.0');
  const tagged = git('rev-parse', 'HEAD');
  save('shared/code.ts', '2');
  const command = fileURLToPath(new URL('../../scripts/evidence.ts', import.meta.url));
  const run = spawnSync(process.execPath, [command, '--item', 'release-update', '--verdict', 'pass',
    '--browser', 'Chrome 159.0.1.2', '--commit', 'v0.9.0', '--measure', 'restarts=1', '--measure', 'from=v0.0.2',
    '--source', 'manual run'], { cwd, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const written = JSON.parse(readFileSync(join(cwd, 'evidence/release-update.json'), 'utf8'));
  assert.equal(written.commit, tagged);
  assert.deepEqual(written.measurements, { restarts: 1, from: 'v0.0.2' });
});

test('check:g6 reads the hosted run, keeps results across document changes and exits by the verdict', (t) => {
  const { cwd, save, write } = repository(t);
  const head = save('shared/code.ts', '1');
  for (const item of evidenceChecks.keys()) write(`evidence/${item}.json`, JSON.stringify({ ...evidenceFor(item), commit: head }));
  for (const file of ['docs/PRD.md', 'README.md', 'site/index.html', '.scratch/notes.md']) save(file, 'text');

  const bin = mkdtempSync(join(tmpdir(), 'check-g6-bin-'));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  const hosted = hostedRun();
  const listed = { databaseId: 1, headSha: head, status: 'completed', event: 'workflow_dispatch', displayTitle: 'CI' };
  const setGh = (runs: object[], broken = false, view: object = {}) => {
    writeFileSync(join(bin, 'gh'), `#!${process.execPath}
      const args = process.argv.slice(2);
      if (${broken}) { console.error('no network'); process.exit(1); }
      if (args[1] === 'list') console.log(${JSON.stringify(JSON.stringify(runs))});
      else if (args.includes('--log')) console.log(${JSON.stringify(hosted.log)});
      else if (args[2] !== '1') { console.error('asked for run ' + args[2]); process.exit(1); }
      else console.log(${JSON.stringify(JSON.stringify({
        ...listed, url: hosted.url, conclusion: 'success', workflowName: 'CI', jobs: hosted.jobs, ...view,
      }))});
    `);
    chmodSync(join(bin, 'gh'), 0o755);
  };
  const script = fileURLToPath(new URL('../../scripts/check-g6.ts', import.meta.url));
  const run = (...args: string[]) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [script, ...args], {
      cwd, encoding: 'utf8', env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` },
    });
    return { status, output: stdout + stderr };
  };

  setGh([{ ...listed, databaseId: 9, event: 'pull_request' }, { ...listed, databaseId: 8, status: 'in_progress' }, listed]);
  const passing = run();
  assert.equal(passing.status, 0, passing.output);
  assert.match(passing.output, /0 of 10001 Person clicks landed/);
  assert.equal(run('--run', '1').status, 0);

  // A dispatch of the benchmark is a run of the same workflow, but it tests nothing.
  const workflow = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const displayTitle = /^run-name: .+ && '(.+?)' /m.exec(workflow)![1];
  const benchmark = { ...listed, databaseId: 7, displayTitle };
  setGh([benchmark, listed]);
  assert.equal(run().status, 0, 'The CI run behind a newer benchmark run counts');
  setGh([benchmark]);
  assert.match(run().output, /missing +unit-tests[^]*no finished full CI run/);
  setGh([listed], false, { displayTitle });
  assert.match(run('--run', '1').output, /missing +unit-tests[^]*run 1 is not a full CI run/);

  setGh([listed], true);
  const unreadable = run();
  assert.equal(unreadable.status, 1);
  assert.match(unreadable.output, /missing +unit-tests/);
  for (const view of [{ headSha: undefined }, { headSha: 'HEAD' }, { url: undefined }, { jobs: undefined }, { status: 'queued' }]) {
    setGh([listed], false, view);
    assert.match(run('--run', '1').output, /missing +unit-tests/);
  }
  setGh([]);
  assert.match(run().output, /missing +unit-tests/);

  setGh([listed]);
  write('extension/new.ts', '');
  const untracked = run();
  assert.equal(untracked.status, 1);
  assert.match(untracked.output, /stale +unit-tests/);
  save('extension/new.ts', '');
  assert.match(run().output, /stale +gnome-session/);
  rmSync(join(cwd, 'extension/new.ts'));
  assert.match(run().output, /stale +gnome-session/, 'Old code in the working tree is not the commit under test');
});
