import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const checker = fileURLToPath(new URL('../../scripts/check-tool-schemas.ts', import.meta.url));
const specification = readFileSync(new URL('../../docs/Technical specification.md', import.meta.url), 'utf8');

function checkFixture(markdown: string, sourceFixture?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'browser-pact-tool-schemas-'));
  const path = join(dir, 'fixture.md');
  try {
    writeFileSync(path, markdown);
    const args = [checker, path];
    if (sourceFixture) {
      const preload = join(dir, 'tool-fixture.mjs');
      const source = new URL('../../mcp/tool-schemas.ts', import.meta.url);
      const zod = import.meta.resolve('zod');
      writeFileSync(preload, `
        import { tools } from ${JSON.stringify(source.href)};
        import { z } from ${JSON.stringify(zod)};
        ${sourceFixture}
      `);
      args.unshift('--import', preload);
    }
    const result = spawnSync(process.execPath, args, { encoding: 'utf8' });
    assert.equal(result.error, undefined);
    assert.equal(result.signal, null);
    return result;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a matching specification passes even if a tool description is reworded', () => {
  const result = checkFixture(specification.replace('Tabs stay for the person', 'The person keeps the tabs'));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /41 tools/);
});

const mismatches = [
  ['missing tool', /^\| `spaces_list`[^\n]*\n/m, '', /spaces_list.*extra tool/],
  ['extra tool', /^(\| `spaces_list`[^\n]*)$/m, '$1\n| `spaces_other` | – | Lists other Spaces |', /spaces_other.*missing tool/],
  ['wrong parameter name', '`reason` (≤ 200)', '`cause` (≤ 200)', /space_handoff\.cause.*missing parameter/],
  ['wrong type', /(`delayMs\?` )\([^)]+\)/, '$1(string 0–120,000)', /browser_wait\.delayMs.*type/],
  ['wrong common type', 'a **target** is a string', 'a **target** is an integer', /browser_click\.target.*type.*integer.*string/],
  ['wrong default', 'default 60,000', 'default 59,000', /space_wait_for_control\.timeoutMs.*default.*59000.*60000/],
  ['wrong lower limit', '`name` (1–80', '`name` (2–80', /spaces_create\.name.*minimum code points.*2.*1/],
  ['wrong length unit', 'String length limits count Unicode code points.', 'String length limits count UTF-16 units.', /string length unit.*Unicode code points.*UTF-16 units/],
  ['wrong upper limit', '`name` (1–80', '`name` (1–81', /spaces_create\.name.*maximum code points.*81.*80/],
  ['wrong enum', /(?<=waitUntil` \()load \\\| commit \\\| none/, 'load \\| commit \\| other', /browser_navigate\.waitUntil.*enum/],
  ['wrong required flag', '`name` (1–80', '`name?` (1–80', /spaces_create\.name.*required.*false.*true/],
  ['changed instructions', 'Work inside a Space you own.', 'Work inside a Space you owe.', /Agent instructions.*line 3, column/],
  ['changed instructions whitespace', 'Work inside a Space you own.', 'Work inside a Space you own. ', /Agent instructions.*line 3, column/],
] satisfies [string, string | RegExp, string, RegExp][];

for (const [name, before, after, diagnostic] of mismatches) {
  test(`the check reports ${name}`, () => {
    const fixture = specification.replace(before, after);
    assert.notEqual(fixture, specification, 'fixture must change');
    const result = checkFixture(fixture);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, diagnostic);
  });
}

test('the check prints every mismatch, including a nested limit and shared options', () => {
  const fixture = specification
    .replace('name ≤ 100', 'name ≤ 101')
    .replace('int 100–60,000', 'int 100–59,000');
  const result = checkFixture(fixture);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /browser_report\.fields\[\]\.name.*maximum.*101.*100/);
  assert.match(result.stderr, /browser_click\.waitTimeoutMs.*maximum.*59000.*60000/);
  assert.match(result.stderr, /browser_drag\.waitTimeoutMs.*maximum.*59000.*60000/);
});

test('the check reports format and other constraints emitted by the source schema', () => {
  const result = checkFixture(specification, `
    const create = tools.find(({ name }) => name === 'spaces_create');
    create.inputSchema = create.inputSchema.extend({ url: z.url().optional() });
    const close = tools.find(({ name }) => name === 'spaces_close');
    close.inputSchema = close.inputSchema.extend({ spaceId: z.int().multipleOf(2) });
  `);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /spaces_create\.url: format: expected unset, got "uri"/);
  assert.match(result.stderr, /spaces_close\.spaceId: multipleOf: expected unset, got 2/);
});

test('the check reports instructions and tool descriptions that an Agent client would cut', () => {
  const result = checkFixture(specification.replace('Work inside a Space you own.', `$& ${'x'.repeat(4_000)}`), `
    const long = tools.find(({ name }) => name === 'browser_click');
    long.description = 'x'.repeat(4_001);
    const longest = tools.find(({ name }) => name === 'browser_type');
    longest.description = 'x'.repeat(4_000);
  `);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /^Agent instructions: \d+ characters, maximum 4000$/m);
  assert.match(result.stderr, /^browser_click: description: 4001 characters, maximum 4000$/m);
  assert.doesNotMatch(result.stderr, /browser_type: description/);
});

test('length limits count Unicode code points for tool parameters and nested strings', async () => {
  const { tools } = await import('../../mcp/tool-schemas.ts');
  const create = tools.find(({ name }) => name === 'spaces_create')!.inputSchema;
  assert.equal(create.safeParse({ name: '🌐'.repeat(80) }).success, true);
  assert.equal(create.safeParse({ name: '🌐'.repeat(81) }).success, false);

  assert.equal(create.safeParse({ name: '' }).success, false);

  const report = tools.find(({ name }) => name === 'browser_report')!.inputSchema;
  const input = { tabId: 1, action: 'note', fields: [{ name: '🌐'.repeat(100) }] };
  assert.equal(report.safeParse(input).success, true);
  input.fields[0].name += 'x';
  assert.equal(report.safeParse(input).success, false);
});
