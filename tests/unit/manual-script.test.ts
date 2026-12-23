import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { evidenceChecks, judge } from '../../scripts/g6-checks.ts';
import type { Evidence } from '../../scripts/g6-checks.ts';
import { loadManualScripts, runManualScript } from '../e2e/manual-script.ts';
import type { ManualScript } from '../e2e/manual-script.ts';

const item = 'manual-overview-dock';
const script: ManualScript = {
  item,
  title: 'Example',
  points: { 'Edge light': 'A red glow on all four sides.', Dock: 'It moves with the mouse.' },
  async run({ check, tested }) {
    tested({ browserVersion: 'Chrome/150.0.1.2' });
    await check('Edge light');
    await check('Dock');
  },
};

function operator(t: TestContext, answers: (string | undefined)[], changes: Partial<ManualScript> = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'manual-script-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, `${item}.json`);
  const printed: string[] = [];
  const run = () => runManualScript({ ...script, ...changes }, 'example', {
    directory, print: (line) => printed.push(line), ask: async () => answers.shift(),
  });
  const evidence = () => JSON.parse(readFileSync(file, 'utf8')) as Evidence;
  return { file, printed, run, evidence };
}

test('a manual script prints each expectation and records a verdict for each point', async (t) => {
  const { file, printed, run, evidence } = operator(t, ['y', 'maybe', 'YES']);
  assert.equal(await run(), 'pass');
  for (const text of Object.values(script.points)) assert.ok(printed.some((line) => line.includes(text)), text);
  const { verdict, measurements, browserVersion, source } = evidence();
  assert.deepEqual({ verdict, measurements, browserVersion, source }, {
    verdict: 'pass', measurements: { 'Edge light': 'pass', Dock: 'pass' },
    browserVersion: 'Chrome/150.0.1.2', source: 'npm run manual -- example',
  });

  // The gate reads it, and accepts it only from macOS.
  const verdictFrom = (os: string) => {
    const found = { ...evidence(), platform: { ...evidence().platform, os } };
    return judge({
      run: { unreadable: '' }, sameCode: new Set([found.commit]), privateWords: [],
      files: [{ name: `${item}.json`, text: JSON.stringify(found) }],
    }).flatMap(({ checks }) => checks).find(({ id }) => id === item)?.verdict;
  };
  assert.equal(verdictFrom('macOS 15.2'), 'pass');
  assert.equal(verdictFrom('Ubuntu 24.04.3 LTS'), 'fail');
  assert.ok(existsSync(file));
});

test('one failed point fails the evidence, and the other points are still judged', async (t) => {
  const seen: string[] = [];
  const { run, evidence } = operator(t, ['n', 'y'], {
    async run({ check, tested }) {
      tested({ browserVersion: 'Chrome/150.0.1.2' });
      seen.push(await check('Edge light'), await check('Dock'));
    },
  });
  assert.equal(await run(), 'fail');
  assert.deepEqual(seen, ['fail', 'pass'], 'The script should learn each verdict');
  assert.equal(evidence().verdict, 'fail');
  assert.deepEqual(evidence().measurements, { 'Edge light': 'fail', Dock: 'pass' });
});

test('a stopped or broken script leaves no evidence, not even from an earlier run', async (t) => {
  const broken = async ({ check }: Parameters<ManualScript['run']>[0]) => {
    await check('Edge light');
    throw new Error('Chrome exited');
  };
  const unjudged = async ({ check, tested }: Parameters<ManualScript['run']>[0]) => {
    tested({ browserVersion: 'Chrome/150.0.1.2' });
    await check('Edge light');
  };
  const badScene = async ({ check }: Parameters<ManualScript['run']>[0]) => {
    await check('Edge light', async () => { throw new Error('The scene broke'); });
  };
  const cases: [(string | undefined)[], Partial<ManualScript>, RegExp | 'stopped'][] = [
    [['y', 'q'], {}, 'stopped'],
    [['y', undefined], {}, 'stopped'],
    [['y'], { run: broken }, /Chrome exited/],
    [['y'], { run: unjudged }, /Dock has no verdict/],
    [['y'], { run: badScene }, /The scene broke/],
  ];
  for (const [answers, changes, outcome] of cases) {
    const { file, run } = operator(t, answers, changes);
    writeFileSync(file, '{"verdict":"pass"}');
    if (outcome === 'stopped') assert.equal(await run(), 'stopped');
    else await assert.rejects(run, outcome);
    assert.equal(existsSync(file), false);
  }
});

test('a stop after the last answer leaves no evidence', async (t) => {
  const { file } = operator(t, []);
  const stop = new AbortController();
  const verdict = await runManualScript({
    ...script,
    async run(run) {
      await script.run(run);
      stop.abort();
    },
  }, 'example', { directory: join(file, '..'), print: () => {}, ask: async () => 'y', stop: stop.signal });
  assert.equal(verdict, 'stopped');
  assert.equal(existsSync(file), false);
});

test('an earlier pass is gone before the build, so a stop during the build leaves none', async (t) => {
  const { file } = operator(t, []);
  writeFileSync(file, '{"verdict":"pass"}');
  let left = true;
  await assert.rejects(runManualScript(script, 'example', {
    directory: join(file, '..'), print: () => {}, ask: async () => 'y',
    build() {
      left = existsSync(file);
      throw new Error('The build stopped');
    },
  }), /The build stopped/);
  assert.equal(left, false);
});

test('a verdict that the script measures is shown and recorded, and one failure fails the evidence', async (t) => {
  const { printed, run, evidence } = operator(t, ['', 'y'], {
    async run({ check, measured, proceed, tested }) {
      tested({ browserVersion: 'Chrome/150.0.1.2' });
      await proceed();
      await check('Edge light');
      measured('Dock', false, 'it stayed where it was');
    },
  });
  assert.equal(await run(), 'fail');
  assert.ok(printed.some((line) => line.includes('it stayed where it was') && line.includes(script.points.Dock)));
  assert.deepEqual(evidence().measurements, { 'Edge light': 'pass', Dock: 'fail' });
});

test('a Person who does not go on after a warning stops the script', async (t) => {
  for (const answer of ['q', undefined]) {
    const { file, run } = operator(t, [answer], {
      async run({ proceed }) {
        await proceed();
        assert.fail('The script should not go on');
      },
    });
    assert.equal(await run(), 'stopped');
    assert.equal(existsSync(file), false);
  }
});

test('a script that tests a release records the commit of the release', async (t) => {
  const { run, evidence } = operator(t, ['y', 'y'], {
    async run(run) {
      run.tested({ commit: 'HEAD' });
      await script.run(run);
    },
  });
  await run();
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
  assert.equal(evidence().commit, head);
});

test('the scene repeats until the Person answers', async (t) => {
  let plays = 0;
  let enough = () => {};
  const played = new Promise<void>((resolve) => { enough = resolve; });
  const { file } = operator(t, []);
  await runManualScript({
    ...script,
    async run({ check, tested }) {
      tested({ browserVersion: 'Chrome/150.0.1.2' });
      await check('Edge light', async () => { if (++plays === 3) enough(); });
      const before = plays;
      await check('Dock');
      assert.equal(plays, before, 'The scene should stop with the answer');
    },
  }, 'example', {
    directory: join(file, '..'), print: () => {}, repeatMs: 1,
    ask: async () => { await played; return 'y'; },
  });
  assert.ok(plays >= 3);
});

test('a scene that plays on its own ends with the answer', async (t) => {
  let ended = false;
  const { run } = operator(t, ['y', 'y'], {
    async run({ check, tested }) {
      tested({ browserVersion: 'Chrome/150.0.1.2' });
      await check('Edge light', (answered) => new Promise<void>((resolve) => {
        answered.addEventListener('abort', () => { ended = true; resolve(); });
      }));
      assert.ok(ended);
      await check('Dock');
    },
  });
  assert.equal(await run(), 'pass');
});

test('the script shows a state it reads once for each change, and the verdict stays with the Person', async (t) => {
  // A value that is seen only once is still changing.
  const values = ['Agent', 'Agent', 'Agent', 'passing', 'You', 'You', 'You'];
  let enough = () => {};
  const seen = new Promise<void>((resolve) => { enough = resolve; });
  const { file, evidence } = operator(t, []);
  const printed: string[] = [];
  await runManualScript({
    ...script,
    async run({ check, tested }) {
      tested({ browserVersion: 'Chrome/150.0.1.2' });
      await check('Edge light', undefined, async () => {
        if (values.length > 1) return `In control: ${values.shift()}`;
        enough();
        return `In control: ${values[0]}`;
      });
      await check('Dock');
    },
  }, 'example', {
    directory: join(file, '..'), print: (line) => printed.push(line), stateMs: 1,
    ask: async () => { await seen; return 'n'; },
  });
  assert.deepEqual(printed.filter((line) => line.includes('In control')),
    ['  The script sees: In control: Agent', '  The script sees: In control: You']);
  assert.deepEqual(evidence().measurements, { 'Edge light': 'fail', Dock: 'fail' });
});

test('a state that cannot be read is shown, and the Person can still answer', async (t) => {
  const { file, evidence } = operator(t, []);
  const printed: string[] = [];
  let enough = () => {};
  const failed = new Promise<void>((resolve) => { enough = resolve; });
  let reads = 0;
  await runManualScript({
    ...script,
    async run({ check, tested }) {
      tested({ browserVersion: 'Chrome/150.0.1.2' });
      await check('Edge light', undefined, async () => {
        if (++reads === 3) enough();
        throw new Error('The page is gone');
      });
      await check('Dock');
    },
  }, 'example', {
    directory: join(file, '..'), print: (line) => printed.push(line), stateMs: 1,
    ask: async () => { await failed; return 'n'; },
  });
  assert.deepEqual(printed.filter((line) => line.includes('sees')), ['  The script sees: nothing (The page is gone)']);
  assert.equal(evidence().verdict, 'fail');
});

test('a Person who stops does not wait for a scene that hangs', { timeout: 5_000 }, async (t) => {
  const { file, run } = operator(t, ['q'], {
    async run({ check }) { await check('Edge light', () => new Promise(() => {})); },
  });
  assert.equal(await run(), 'stopped');
  assert.equal(existsSync(file), false);
});

test('every manual script belongs to a check of the gate and stays out of the automated suite', async () => {
  const scripts = await loadManualScripts();
  const files = globSync('tests/**/*.manual.ts', { cwd: fileURLToPath(new URL('../../', import.meta.url)) });
  assert.equal(scripts.size, files.length);
  const items = [...scripts.values()].map((found) => found.item);
  assert.equal(new Set(items).size, items.length);
  for (const [name, found] of scripts) {
    // The GNOME session is a check of its own, besides the manual scripts for macOS.
    const item = name === 'gnome-session' ? name : `manual-${name}`;
    assert.ok(evidenceChecks.has(found.item) && found.item === item, name);
    assert.ok(Object.keys(found.points).length > 0, name);
  }
  const suite = fileURLToPath(new URL('../../scripts/e2e-ci.mjs', import.meta.url));
  const asked = spawnSync(process.execPath, [suite, files[0]], { encoding: 'utf8' });
  assert.notEqual(asked.status, 0);
  assert.match(asked.stderr, /Unknown e2e file/);
});

test('the manual command needs a Person at a terminal', () => {
  const command = fileURLToPath(new URL('../e2e/manual-script.ts', import.meta.url));
  const run = (...args: string[]) => spawnSync(process.execPath, [command, ...args], { encoding: 'utf8', input: 'y\n' });
  const piped = run('overlay-visuals');
  assert.equal(piped.status, 2, piped.stderr);
  assert.match(piped.stderr, /terminal/);
  const unknown = run('nothing');
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /overlay-visuals/);
});
