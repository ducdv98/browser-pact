import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const script = fileURLToPath(new URL('../../scripts/cdp-protocol-diff.mjs', import.meta.url));

test('the committed known-methods module passes the offline check', () => {
  const result = spawnSync(process.execPath, [script, '--check'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'cdp-methods-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const output = join(directory, 'cdp-known-methods.ts');

  function protocol(version: string, kind: 'browser' | 'js', domain: string, commands: string[]) {
    const revision = join(directory, version);
    mkdirSync(revision, { recursive: true });
    writeFileSync(join(revision, `${kind}_protocol.json`), JSON.stringify({
      domains: [{ domain, commands: commands.map((name) => ({ name })), events: [{ name: 'changed' }] }],
    }));
  }

  function run(...args: string[]) {
    return spawnSync(process.execPath, [script, ...args, '--output', output], { encoding: 'utf8' });
  }

  function generate(...args: string[]) {
    return run('--history', '--protocol-dir', directory, '--chrome-version', '126.0.0.0', ...args);
  }

  protocol('125.0.0.0', 'browser', 'Page', ['navigate', 'historical']);
  protocol('125.0.0.0', 'js', 'Runtime', ['enable']);
  protocol('125.0.0.1', 'browser', 'Page', ['navigate', 'brieflyAvailable']);
  protocol('125.0.0.1', 'js', 'Runtime', ['enable']);
  protocol('126.0.0.0', 'browser', 'Page', ['navigate', 'captureScreenshot']);
  protocol('126.0.0.0', 'js', 'Debugger', ['stepInto', 'enable']);
  protocol('124.0.0.0', 'browser', 'Page', ['tooOld']);
  protocol('126.0.0.1', 'browser', 'Page', ['tooNew']);

  return { generate, output, run };
}

test('generates a sorted union of browser and JS commands across the supported versions', async (t) => {
  const { generate, output } = fixture(t);
  const result = generate();
  assert.equal(result.status, 0, result.stderr);

  const { CDP_KNOWN_METHODS } = await import(pathToFileURL(output).href);
  assert.deepEqual([...CDP_KNOWN_METHODS], [
    'Debugger.enable',
    'Debugger.stepInto',
    'Page.brieflyAvailable',
    'Page.captureScreenshot',
    'Page.historical',
    'Page.navigate',
    'Runtime.enable',
  ]);
  const first = readFileSync(output, 'utf8');
  const second = generate();
  assert.equal(second.status, 0, second.stderr);
  assert.equal(readFileSync(output, 'utf8'), first);
});

test('reports additions and removals against the existing generated module', (t) => {
  const { generate, output, run } = fixture(t);
  const old = generate('--chrome-version', '125.0.0.0');
  assert.equal(old.status, 0, old.stderr);
  const previous = readFileSync(output, 'utf8').replace('Page.historical', 'Page.obsolete');
  writeFileSync(output, previous);

  const stale = generate('--check-fresh');
  assert.equal(stale.status, 1);
  assert.match(stale.stdout, /Added[\s\S]+\+ Debugger\.enable[\s\S]+\+ Page\.historical/);
  assert.match(stale.stdout, /Removed[\s\S]+- Page\.obsolete/);
  assert.doesNotMatch(stale.stdout, /^[+-] Page\.navigate$/m);
  assert.equal(readFileSync(output, 'utf8'), previous);

  const updated = generate();
  assert.equal(updated.status, 0, updated.stderr);
  assert.equal(updated.stdout, stale.stdout);
  const current = generate('--check-fresh');
  assert.equal(current.status, 0, current.stderr);
  assert.match(current.stdout, /Added \(0\)[\s\S]+Removed \(0\)/);
  assert.equal(run('--check').status, 0);
});

test('the offline check rejects unsorted, duplicate and malformed entries', (t) => {
  const { generate, output, run } = fixture(t);
  const result = generate();
  assert.equal(result.status, 0, result.stderr);
  const valid = readFileSync(output, 'utf8');
  const invalidSources = [
    valid.replace("  'Debugger.enable',\n  'Debugger.stepInto',", "  'Debugger.stepInto',\n  'Debugger.enable',"),
    valid.replace("  'Debugger.enable',", "  'Debugger.enable',\n  'Debugger.enable',"),
    valid.replace('Debugger.enable', 'Debugger..enable'),
  ];

  for (const source of invalidSources) {
    writeFileSync(output, source);
    const invalid = run('--check');
    assert.equal(invalid.status, 1, invalid.stderr);
    assert.match(invalid.stderr, /Invalid or unsorted CDP known-methods module/);
    assert.equal(readFileSync(output, 'utf8'), source);
  }
});
