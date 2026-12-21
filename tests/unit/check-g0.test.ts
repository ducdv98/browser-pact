import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { g1E2eFiles, g1UnitFiles } from '../../scripts/g1-files.ts';
import { g2E2eFiles, g2UnitFiles } from '../../scripts/g2-files.ts';
import { g3E2eFiles, g3UnitFiles } from '../../scripts/g3-files.ts';
import { ffmpegExportTest, ffmpegSkipReason, g4E2eFiles, g4UnitFiles } from '../../scripts/g4-files.ts';
import { g5E2eFiles, g5UnitFiles, releaseWorkflowFile } from '../../scripts/g5-files.ts';

const gate = fileURLToPath(new URL('../../scripts/check-g0.ts', import.meta.url));
const smoke = 'tests/e2e/harness-smoke.test.ts';
const g1Files = [...g1UnitFiles.keys(), ...g1E2eFiles, smoke];
const g2Files = [...g2UnitFiles.keys(), ...g2E2eFiles];
const g3Files = [...g3UnitFiles.keys(), ...g3E2eFiles];
const g4Files = [...g4UnitFiles.keys(), ...g4E2eFiles];
const g5Files = [...g5UnitFiles.keys(), ...g5E2eFiles];

function fixture(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), 'check-g0-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));

  function write(file: string, body: string) {
    const path = join(cwd, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, body);
  }

  function cases(file: string, body: string) {
    write(file, `
      import assert from 'node:assert/strict';
      import { test } from 'node:test';
      ${body}
    `);
  }

  function run(...args: string[]) {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(process.execPath, [gate, ...args], {
      cwd, env, encoding: 'utf8', timeout: 30_000,
    });
    assert.ifError(result.error);
    return { status: result.status, output: result.stdout + result.stderr };
  }

  return { write, cases, run };
}

test('the gate reports planned module failures and failures against the placeholders', (t) => {
  const { write, cases, run } = fixture(t);
  const control = 'tests/unit/control.test.ts';
  const brokerClient = 'tests/unit/broker-client.test.ts';
  const broker = 'tests/unit/broker.test.ts';
  const isolation = 'tests/e2e/isolation.test.ts';

  write(control, "import '../../shared/control.ts';");
  cases(brokerClient, `
    test('dynamic import', () => import('../../mcp/broker-client.ts?lazy'));
    test('require resolution', async () => {
      const { createRequire } = await import('node:module');
      const { fileURLToPath } = await import('node:url');
      createRequire(import.meta.url).resolve(fileURLToPath(new URL('../../mcp/broker-client.ts', import.meta.url)));
    });
  `);
  cases(broker, `
    test('broker socket', () => {
      assert.fail('Not implemented in this build. The broker did not serve its socket.');
    });
  `);
  cases(isolation, `
    test('space creation report', () => {
      throw Object.assign(new Error('INTERNAL: Not implemented in this build.'), { placeholderReply: true });
    });
    test('space creation assertion', () => {
      try { assert.match('INTERNAL: Not implemented in this build.', /^NOT_OWNER:/); }
      catch (error) { throw Object.assign(error, { placeholderReply: true }); }
    });
  `);

  const { status, output } = run(control, brokerClient, broker, isolation);
  assert.equal(status, 0, output);
  assert.match(output, /Test file.+Failure.+Classification/);
  assert.match(output, /control\.test\.ts.+feature missing.+shared\/control\.ts/);
  assert.match(output, /dynamic import.+feature missing.+mcp\/broker-client\.ts/);
  assert.match(output, /require resolution.+feature missing.+broker-client\.ts/);
  assert.match(output, /broker socket.+feature missing/);
  assert.match(output, /space creation report.+feature missing/);
  assert.match(output, /space creation assertion.+feature missing/);
});

test('the gate rejects harness errors, missing or skipped files, and unexpected passes', (t) => {
  const { write, cases, run } = fixture(t);
  const control = 'tests/unit/control.test.ts';
  const broker = 'tests/unit/broker.test.ts';
  const isolation = 'tests/e2e/isolation.test.ts';
  const cdpScope = 'tests/e2e/cdp-scope.test.ts';
  const close = 'tests/e2e/close-space.test.ts';
  const local = 'tests/e2e/local-files.test.ts';

  write(control, "import './missing-test-helper.ts';");
  cases(broker, `test('broker timeout', () => { throw new Error('The broker did not accept connections. Broker ready'); });`);
  cases(isolation, `
    test('feature missing', () => {
      throw Object.assign(new Error('INTERNAL: Not implemented in this build.'), { placeholderReply: true });
    });
    test('assertion before the first tool call', () => { assert.equal(0, 1); });
    test('teardown failed', () => {
      throw Object.assign(new Error('INTERNAL: Not implemented in this build. Teardown also failed.'), {
        name: 'HarnessError', placeholderReply: true,
      });
    });
    test('failure before a tool replied', () => { throw new Error('INTERNAL: Not implemented in this build.'); });
  `);
  cases(cdpScope, `test('skipped scope case', { skip: 'display unavailable' }, () => {});`);
  cases(close, `test('passing close case', () => {});`);

  const { status, output } = run(control, broker, isolation, cdpScope, close, local);
  assert.equal(status, 1, output);
  assert.match(output, /control\.test\.ts.+harness error.+missing-test-helper\.ts/);
  assert.match(output, /broker timeout.+harness error/);
  assert.match(output, /assertion before the first tool call.+harness error/);
  assert.match(output, /teardown failed.+harness error/);
  assert.match(output, /failure before a tool replied.+harness error/);
  assert.match(output, /skipped scope case.+harness error.+display unavailable/);
  assert.match(output, /close-space\.test\.ts.+harness error.+passed unexpectedly/);
  assert.match(output, /local-files\.test\.ts.+harness error.+file is missing/);
});

test('the gate fails on an unrelated assertion after a placeholder reply', (t) => {
  const { cases, run } = fixture(t);
  const isolation = 'tests/e2e/isolation.test.ts';
  cases(isolation, `
    test('unrelated assertion', () => {
      try { assert.equal(0, 1, 'expected the tab to be open'); }
      catch (error) { throw Object.assign(error, { placeholderReply: true }); }
    });
  `);

  const { status, output } = run(isolation);
  assert.equal(status, 1, output);
  assert.match(output, /unrelated assertion.+harness error.+expected the tab to be open/);
});

test('G1 passes when all required files and the harness smoke test pass', (t) => {
  const { cases, run } = fixture(t);
  assert.equal(g1UnitFiles.size, 6);
  assert.equal(g1E2eFiles.size, 5);
  for (const file of g1Files) cases(file, `test('passes', () => {});`);

  const { status, output } = run('--g1');
  assert.equal(status, 0, output);
  for (const file of g1Files) assert.ok(output.includes(`| ${file} | (file) | pass |`), output);
});

test('G0 with passes allowed accepts a feature failure that G1 rejects', (t) => {
  const { cases, run } = fixture(t);
  for (const file of g1Files) cases(file, `test('passes', () => {});`);
  for (const file of [...g2Files, ...g3Files, ...g4Files, ...g5Files]) cases(file, `test('passes', () => {});`);
  cases('tests/e2e/isolation.test.ts', `
    test('space creation report', () => {
      throw Object.assign(new Error('INTERNAL: Not implemented in this build.'), { placeholderReply: true });
    });
  `);

  const { status, output } = run('--allow-passes');
  assert.equal(status, 0, output);
  assert.match(output, /space creation report.+feature missing/);
  assert.ok(output.includes(`| ${smoke} | (file) | pass |`), output);

  const strict = run('--g1');
  assert.equal(strict.status, 1, strict.output);
  assert.match(strict.output, /space creation report.+feature missing/);
});

test('retry-aware G1 reruns only the failing e2e file and reports it as flaky', (t) => {
  const { cases, run } = fixture(t);
  for (const file of g1Files) cases(file, `test('passes', () => {});`);
  cases('tests/e2e/unrelated.test.ts', `test('outside G1', () => assert.fail('unexpected file'));`);
  const flaky = 'tests/e2e/close-space.test.ts';
  cases(flaky, `
    import { existsSync, writeFileSync } from 'node:fs';
    test('passes on retry', () => {
      if (existsSync('attempted')) return;
      writeFileSync('attempted', '');
      assert.fail('first attempt');
    });
  `);
  const result = run('--g1', '--retry-e2e');
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /::warning::Flaky e2e file tests\/e2e\/close-space\.test\.ts passed on retry/);
  assert.doesNotMatch(result.output, /unrelated\.test\.ts/);
});

test('G1 rejects feature failures, harness errors, and incomplete runs', (t) => {
  const { cases, run } = fixture(t);
  const localFiles = 'tests/e2e/local-files.test.ts';
  for (const file of g1Files) {
    if (file !== localFiles) cases(file, `test('passes', () => {});`);
  }
  cases('tests/unit/broker.test.ts', `
    test('broker socket', () => {
      assert.fail('Not implemented in this build. The broker did not serve its socket.');
    });
  `);
  cases('tests/e2e/isolation.test.ts', `
    test('Chrome setup', () => {
      throw Object.assign(new Error('Could not start Chrome'), { name: 'HarnessError' });
    });
  `);
  cases('tests/e2e/cdp-scope.test.ts', `
    test('scope case', { skip: 'display unavailable' }, () => {});
  `);
  cases('tests/e2e/close-space.test.ts', '');
  cases(smoke, `
    test('out-of-phase tool', () => {
      assert.equal('success', 'INTERNAL: Not implemented in this build.');
    });
  `);

  const { status, output } = run('--g1');
  assert.equal(status, 1, output);
  assert.match(output, /broker socket.+feature missing/);
  assert.match(output, /Chrome setup.+harness error.+Could not start Chrome/);
  assert.match(output, /scope case.+harness error.+display unavailable/);
  assert.match(output, /close-space\.test\.ts.+harness error.+No tests ran/);
  assert.match(output, /local-files\.test\.ts.+harness error.+file is missing/);
  assert.match(output, /harness-smoke\.test\.ts.+out-of-phase tool.+harness error/);
});

test('G0 classifies G2 placeholders and rejects other import and setup failures', (t) => {
  const { write, cases, run } = fixture(t);
  const snapshot = 'tests/unit/snapshot.test.ts';
  const focus = 'tests/unit/focus.test.ts';
  const acceptance = 'tests/e2e/acceptance.test.ts';
  write(snapshot, "import '../../mcp/snapshot.ts';");
  write(focus, "import '../../shared/missing-helper.ts';");
  cases(acceptance, `
    test('missing input', () => {
      throw Object.assign(new Error('INTERNAL: Not implemented in this build.'), { placeholderReply: true });
    });
    test('failed setup', () => {
      throw Object.assign(new Error('INTERNAL: Not implemented in this build.'), {
        name: 'HarnessError', placeholderReply: true,
      });
    });
  `);

  const { status, output } = run('--allow-passes', snapshot, focus, acceptance);
  assert.equal(status, 1, output);
  assert.match(output, /snapshot\.test\.ts.+feature missing.+mcp\/snapshot\.ts/);
  assert.match(output, /focus\.test\.ts.+harness error.+missing-helper\.ts/);
  assert.match(output, /missing input.+feature missing/);
  assert.match(output, /failed setup.+harness error/);
});

test('G2 requires every G2 test and the full G1 gate', (t) => {
  const { write, cases, run } = fixture(t);
  assert.equal(g2UnitFiles.size, 7);
  assert.equal(g2E2eFiles.size, 12);
  for (const file of [...g1Files, ...g2Files]) cases(file, `test('passes', () => {});`);

  const passing = run('--g2', '--retry-e2e');
  assert.equal(passing.status, 0, passing.output);
  for (const file of [...g1Files, ...g2Files]) assert.ok(passing.output.includes(`| ${file} | (file) | pass |`));

  write('tests/unit/snapshot.test.ts', "import '../../mcp/snapshot.ts';");
  cases('tests/e2e/preview-capture.test.ts', `test('preview missing', { skip: true }, () => {});`);
  cases(smoke, `test('smoke failure', () => assert.fail('Chrome unavailable'));`);
  const failing = run('--g2');
  assert.equal(failing.status, 1, failing.output);
  assert.match(failing.output, /snapshot\.test\.ts.+feature missing/);
  assert.match(failing.output, /preview missing.+harness error.+skipped/);
  assert.match(failing.output, /smoke failure.+harness error/);

  cases(smoke, `test('passes', () => {});`);
  const g1 = run('--g1', '--retry-e2e');
  assert.equal(g1.status, 0, g1.output);
  assert.doesNotMatch(g1.output, /tests\/unit\/snapshot\.test\.ts|tests\/e2e\/preview-capture\.test\.ts/);
});

test('G3 requires its files and both prior gates, and only classifies explicit feature placeholders', (t) => {
  const { write, cases, run } = fixture(t);
  assert.equal(g3UnitFiles.size, 8);
  assert.equal(g3E2eFiles.size, 6);
  const files = [...g1Files, ...g2Files, ...g3Files];
  for (const file of files) cases(file, `test('passes', () => {});`);

  const passing = run('--g3', '--retry-e2e');
  assert.equal(passing.status, 0, passing.output);
  for (const file of files) assert.ok(passing.output.includes(`| ${file} | (file) | pass |`));

  write('tests/unit/space-recovery.test.ts', "import '../../extension/src/background/recovery.ts';");
  cases('tests/unit/dock.test.ts', `
    test('existing Dock tests run', () => {});
    test('new Dock rules', () => {
      throw Object.assign(new Error('INTERNAL: Not implemented in this build.'), { missingFeature: 'tuckFor' });
    });
  `);
  cases('tests/e2e/overview.test.ts', `
    test('Overview unavailable', () => {
      throw Object.assign(new Error('INTERNAL: Not implemented in this build.'), { missingFeature: 'Overview page' });
    });
    test('unmarked failure', () => {
      throw new Error('INTERNAL: Not implemented in this build.');
    });
  `);
  cases('tests/e2e/isolation.test.ts', `test('G1 failure', () => assert.fail('G1 regression'));`);
  cases('tests/e2e/preview-capture.test.ts', `test('G2 failure', () => assert.fail('G2 regression'));`);

  const failing = run('--g3');
  assert.equal(failing.status, 1, failing.output);
  assert.match(failing.output, /space-recovery\.test\.ts.+feature missing/);
  assert.match(failing.output, /new Dock rules.+feature missing/);
  assert.match(failing.output, /Overview unavailable.+feature missing/);
  assert.match(failing.output, /unmarked failure.+harness error/);
  assert.match(failing.output, /G1 failure.+harness error/);
  assert.match(failing.output, /G2 failure.+harness error/);
  for (const file of [...g4UnitFiles.keys(), ...g4E2eFiles]) assert.ok(!failing.output.includes(file));
});

test('the unit suite accepts planned G3, G4 and G5 failures and rejects unrelated unit failures', (t) => {
  const { write, cases, run } = fixture(t);
  for (const file of [...g1UnitFiles.keys(), ...g2UnitFiles.keys(), ...g3UnitFiles.keys(), ...g4UnitFiles.keys(), ...g5UnitFiles.keys()]) {
    cases(file, `test('passes', () => {});`);
  }
  cases('tests/unit/baseline.test.ts', `test('passes', () => {});`);
  write('tests/unit/space-recovery.test.ts', "import '../../extension/src/background/recovery.ts';");
  cases('tests/unit/run-sandbox.test.ts', `test('sandbox missing', () => import('../../mcp/run-sandbox.ts'));`);
  const planned = run('--ci-unit');
  assert.equal(planned.status, 0, planned.output);
  assert.match(planned.output, /space-recovery\.test\.ts.+feature missing/);
  assert.match(planned.output, /sandbox missing.+feature missing/);
  cases('tests/unit/dock.test.ts', `test('existing Dock regression', () => assert.fail('wrong label'));`);
  const failing = run('--ci-unit');
  assert.equal(failing.status, 1, failing.output);
  assert.match(failing.output, /existing Dock regression.+harness error/);
});

test('G4 classifies all four planned modules and explicit e2e placeholders in G0', (t) => {
  const { cases, run } = fixture(t);
  assert.equal(g4UnitFiles.size, 4);
  assert.equal(g4E2eFiles.size, 6);
  for (const [file, planned] of g4UnitFiles) {
    const path = relative(dirname(file), planned);
    cases(file, `test('planned module', () => import(${JSON.stringify(path)}));`);
  }
  for (const file of g4E2eFiles) {
    cases(file, `
      test('planned feature', () => {
        throw Object.assign(new Error('INTERNAL: Not implemented in this build.'), { missingFeature: 'G4 surface' });
      });
    `);
  }
  const files = [...g4UnitFiles.keys(), ...g4E2eFiles];
  const classified = run('--allow-passes', ...files);
  assert.equal(classified.status, 0, classified.output);
  for (const file of files) {
    const row = classified.output.split('\n').find((line) => line.startsWith(`| ${file} |`));
    assert.match(row ?? '', /feature missing/);
  }
  cases('tests/unit/report.test.ts', `test('broken import', () => import('./missing-helper.ts'));`);
  cases('tests/e2e/panel.test.ts', `test('failed setup', () => {
    throw Object.assign(new Error('INTERNAL: Not implemented in this build.'),
      { name: 'HarnessError', missingFeature: 'G4 surface' });
  });`);
  const broken = run('--allow-passes', ...files);
  assert.equal(broken.status, 1, broken.output);
  assert.match(broken.output, /broken import.+harness error/);
  assert.match(broken.output, /failed setup.+harness error/);
});

test('G4 includes the previous gates and permits only the ffmpeg export skip with its reason', (t) => {
  const { cases, run } = fixture(t);
  const record = 'tests/e2e/record.test.ts';
  const files = [...g1Files, ...g2Files, ...g3Files, ...g4UnitFiles.keys(), ...g4E2eFiles];
  for (const file of files) cases(file, `test('passes', () => {});`);
  cases(record, `
    test('records and exports HTML', () => {});
    test(${JSON.stringify(ffmpegExportTest)}, { skip: ${JSON.stringify(ffmpegSkipReason)} }, () => {});
  `);

  const passing = run('--g4', '--retry-e2e');
  assert.equal(passing.status, 0, passing.output);
  for (const file of files) assert.ok(passing.output.includes(`| ${file} | (file) | pass |`), file);
  assert.ok(passing.output.includes(`| ${record} | ${ffmpegExportTest} | skip | ${ffmpegSkipReason} |`));

  cases(record, `test('unexpected skip', { skip: ${JSON.stringify(ffmpegSkipReason)} }, () => {});`);
  cases('tests/e2e/panel.test.ts', `test('absent tool', () => {
    throw Object.assign(new Error('INTERNAL: Not implemented in this build.'), { placeholderReply: true });
  });`);
  for (const [phase, file] of [g1Files, g2Files, g3Files].map((files, index) => [index + 1, files[0]] as const)) {
    cases(file, `test('G${phase} regression', () => assert.fail('regression'));`);
  }
  const failing = run('--g4');
  assert.equal(failing.status, 1, failing.output);
  assert.match(failing.output, /unexpected skip.+harness error.+skipped/);
  assert.match(failing.output, /absent tool.+feature missing/);
  for (const phase of [1, 2, 3]) assert.match(failing.output, new RegExp(`G${phase} regression.+harness error`));
});

test('G5 requires every gate and classifies only the declared G5 imports and release workflow', (t) => {
  const { cases, run } = fixture(t);
  const files = [...g1Files, ...g2Files, ...g3Files, ...g4Files, ...g5Files];
  for (const file of files) cases(file, `test('passes', () => {});`);

  const unit = 'tests/unit/release-workflow.test.ts';
  const e2e = 'tests/e2e/release-smoke.test.ts';
  cases(unit, `
    import { readFileSync } from 'node:fs';
    import { resolve } from 'node:path';
    test('version absent', () => import('../../shared/version.ts'));
    test('workflow absent', () => readFileSync(resolve(${JSON.stringify(releaseWorkflowFile)})));
  `);
  cases(e2e, `
    test('build absent', () => import('../../scripts/build-release.ts'));
    test('smoke absent', () => import('../../scripts/smoke-release.ts'));
    test('release layout unavailable', () => {
      throw Object.assign(new Error('INTERNAL: Not implemented in this build.'), { missingFeature: 'release layout' });
    });
  `);
  const planned = run('--allow-passes', unit, e2e);
  assert.equal(planned.status, 0, planned.output);
  for (const name of ['version absent', 'workflow absent', 'build absent', 'smoke absent', 'release layout unavailable']) {
    assert.match(planned.output, new RegExp(`${name}.+feature missing`));
  }
  cases(g4Files[0], `test('G4 regression', () => assert.fail('unexpected'));`);
  cases(e2e, `test('broken smoke helper', () => import('./smoke-helper.ts'));`);
  const failing = run('--g5', '--retry-e2e');
  assert.equal(failing.status, 1, failing.output);
  for (const file of files) assert.ok(failing.output.includes(`| ${file} |`), file);
  assert.match(failing.output, /workflow absent.+feature missing/);
  assert.match(failing.output, /G4 regression.+harness error/);
  assert.match(failing.output, /broken smoke helper.+harness error/);
});
