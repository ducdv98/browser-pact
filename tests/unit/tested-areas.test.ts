import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { evidenceChecks } from '../../scripts/g6-checks.ts';
import { e2eAreas, unitAreas } from '../areas.ts';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const read = (path: string) => readFileSync(`${repo}${path}`, 'utf8');
const files = globSync('tests/**/*.test.ts', { cwd: repo }).map((path) => path.replaceAll('\\', '/')).sort();
const specification = 'docs/Technical specification.md';

/** The areas under one heading of the specification: `- **Name:** ...` in a list, or the first column of the Area table. */
function documentedAreas(text: string, heading: string) {
  const section = text.split(`\n### ${heading}\n`)[1]?.split(/\n#{1,3} /)[0] ?? '';
  const table = section.split(/^\| Area \|.*\n\|[ |-]+\n/m)[1]?.split('\n\n')[0] ?? '';
  return [
    ...[...section.matchAll(/^- \*\*(.+?):\*\* /gm)].map((match) => match[1]),
    ...[...table.matchAll(/^\| (.+?) \|/gm)].map((match) => match[1]),
  ];
}

/** What is wrong between the areas of the specification, the map and the test files, with what to do about it. */
function areaProblems(kind: 'unit' | 'e2e', documented: string[], map: Record<string, readonly string[]>, existing: string[]) {
  const listed = Object.entries(map).flatMap(([area, names]) => names.map((name) => ({ area, file: `tests/${kind}/${name}.test.ts` })));
  return [
    ...documented.filter((area) => !map[area]?.length)
      .map((area) => `The ${kind} area "${area}" of the ${specification} has no test file. Write a test for it and name the file in tests/areas.ts.`),
    ...Object.keys(map).filter((area) => !documented.includes(area))
      .map((area) => `The ${kind} area "${area}" in tests/areas.ts is not in the ${specification}. Describe it there, or correct the name.`),
    ...listed.filter(({ file }) => !existing.includes(file))
      .map(({ area, file }) => `${file}, named for "${area}" in tests/areas.ts, does not exist.`),
    ...existing.filter((file) => file.startsWith(`tests/${kind}/`) && !listed.some((entry) => entry.file === file))
      .map((file) => `${file} has no area. Add it in tests/areas.ts to the area it tests, or to a new one that you also describe in the ${specification}.`),
  ];
}

for (const [kind, heading, map] of [['unit', 'Unit tests', unitAreas], ['e2e', 'End-to-end tests', e2eAreas]] as const) {
  test(`every ${kind} area has its test files and every ${kind} test file has an area`, () => {
    const documented = documentedAreas(read(specification), heading);
    assert.ok(documented.length > 10, `The ${specification} should list the areas under "${heading}"`);
    assert.deepEqual(areaProblems(kind, documented, map, files), []);
  });
}

test('test files are only in tests/unit and tests/e2e, where the runners look', () => {
  assert.deepEqual(files.filter((file) => !/^tests\/(unit|e2e)\/[^/]+$/.test(file)), []);
});

test('the documents state the real number of test files, and of manual scripts that the gate names', () => {
  const count = (kind: string) => files.filter((file) => file.startsWith(`tests/${kind}/`)).length;
  // The gate names every manual script that a release needs, also one that is still to be written.
  const manual = [...evidenceChecks.keys()].filter((id) => id.startsWith('manual-')).length;
  const wrong = ([
    ['docs/PRD.md', /All (\d+) unit test files/, count('unit')],
    ['docs/PRD.md', /All (\d+) end-to-end test files/, count('e2e')],
    ['docs/Architecture design.md', /\| Unit \| (\d+) files/, count('unit')],
    ['docs/Architecture design.md', /\| End to end \| (\d+) files/, count('e2e')],
    ['docs/Architecture design.md', /\| Manual \| (\d+) `\*\.manual\.ts` scripts/, manual],
    [specification, /(\d+) `\*\.manual\.ts` scripts/, manual],
  ] as const).flatMap(([path, pattern, real]) => {
    const found = read(path).match(pattern);
    if (Number(found?.[1]) === real) return [];
    return [`${path}: "${found?.[0] ?? pattern.source}" should say ${real}`];
  });
  assert.deepEqual(wrong, []);
});

test('the area check names an area without a test, an unknown area, a missing file and a file without an area', () => {
  const text = [
    '### Unit tests', '- **Broker:** auth', '- **`browser_run` sandbox:** limits', '### End-to-end tests',
    '| Page | Use |', '| --- | --- |', '| None | Not an area |', '',
    '| Area | What the tests prove |', '| --- | --- |', '| Files | Upload |', '| Recovery | Restart |', '', '### CI', '- **Not here:** x',
  ].join('\n');
  assert.deepEqual(documentedAreas(`\n${text}`, 'Unit tests'), ['Broker', '`browser_run` sandbox']);
  const areas = documentedAreas(`\n${text}`, 'End-to-end tests');
  assert.deepEqual(areas, ['Files', 'Recovery']);
  const problems = areaProblems('e2e', areas, { Files: ['files', 'gone'], Recovery: [], Other: ['files'] },
    ['tests/e2e/files.test.ts', 'tests/e2e/new.test.ts', 'tests/unit/broker.test.ts']);
  assert.deepEqual(problems.map((problem) => problem.match(/^(?:The e2e area "\w+"|\S+?)(?=[ ,])/)?.[0]),
    ['The e2e area "Recovery"', 'The e2e area "Other"', 'tests/e2e/gone.test.ts', 'tests/e2e/new.test.ts']);
  assert.match(problems[3], /has no area\. Add it in tests\/areas\.ts/);
});
