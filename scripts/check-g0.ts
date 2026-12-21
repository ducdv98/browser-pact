import { spawnSync } from 'node:child_process';
import { globSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { run } from 'node:test';
import type { TestEvent } from 'node:test/reporters';
import { parseArgs } from 'node:util';
import { isPlaceholderFailure } from '../tests/e2e/placeholder.ts';
import { fileURLToPath } from 'node:url';
import { g1E2eFiles, g1UnitFiles, harnessSmokeFile } from './g1-files.ts';
import { g2E2eFiles, g2UnitFiles } from './g2-files.ts';
import { g3E2eFiles, g3UnitFiles } from './g3-files.ts';
import { ffmpegExportTest, ffmpegSkipReason, g4E2eFiles, g4UnitFiles } from './g4-files.ts';
import { g5E2eFiles, g5E2eModules, g5UnitFiles, releaseWorkflowFile } from './g5-files.ts';

const earlierUnitModules = new Map([...g1UnitFiles, ...g2UnitFiles, ...g3UnitFiles, ...g4UnitFiles]);
const unitFiles = new Set([...earlierUnitModules.keys(), ...g5UnitFiles.keys()]);
const e2eFiles = new Set([...g1E2eFiles, ...g2E2eFiles, ...g3E2eFiles, ...g4E2eFiles, ...g5E2eFiles]);

const placeholderBrokerAssertion = 'Not implemented in this build. The broker did not serve its socket.';

type TestError = Error & {
  code?: string;
  exitCode?: number;
  failureType?: string;
  signal?: string;
  placeholderReply?: boolean;
  missingFeature?: string;
  path?: string;
};
type TestResult = Extract<TestEvent, { type: 'test:pass' | 'test:fail' }>;
type Failure = {
  name: string;
  label: 'feature missing' | 'harness error';
  detail: string;
};

function classify(file: string, name: string, runnerError: TestError, stderr: string): Failure {
  const cause = runnerError.cause;
  const error = cause instanceof Error ? cause as TestError : runnerError;
  const failure: Failure = { name, label: 'harness error', detail: error.message };

  if (runnerError.signal) return { ...failure, detail: `Test process killed by ${runnerError.signal}` };
  if (error.name === 'HarnessError' || runnerError.failureType !== 'testCodeFailure') {
    return failure;
  }

  const earlierModule = earlierUnitModules.get(file);
  const plannedModules = g5UnitFiles.get(file) ?? g5E2eModules.get(file) ?? (earlierModule ? [earlierModule] : []);
  for (const plannedModule of plannedModules) {
    const missing = `Cannot find module '${resolve(plannedModule)}'`;
    const esmMessage = `${missing} imported from ${resolve(file)}`;
    const requireMessage = `${missing}\nRequire stack:\n- ${resolve(file)}`;
    if ((error.code === 'ERR_MODULE_NOT_FOUND' && error.message === esmMessage) ||
        (error.code === 'MODULE_NOT_FOUND' && error.message === requireMessage)) {
      return { ...failure, label: 'feature missing' };
    }
    // Static imports fail before Node can emit a test event for the case.
    if (runnerError.exitCode === 1 && stderr.split('\n').includes(`Error [ERR_MODULE_NOT_FOUND]: ${esmMessage}`)) {
      return { ...failure, label: 'feature missing', detail: esmMessage };
    }
  }
  if (file === 'tests/unit/release-workflow.test.ts' &&
      error.code === 'ENOENT' && error.path === resolve(releaseWorkflowFile)) {
    return { ...failure, label: 'feature missing' };
  }
  const brokerAssertion = file === 'tests/unit/broker.test.ts' &&
    error.code === 'ERR_ASSERTION' && error.message === placeholderBrokerAssertion;
  const toolFailure = e2eFiles.has(file) && error.placeholderReply && isPlaceholderFailure(error);
  const plannedFeatureFailure = (g3E2eFiles.has(file) || g4E2eFiles.has(file) || g5E2eFiles.has(file)) &&
    Boolean(error.missingFeature) && isPlaceholderFailure(error);
  const dockFailure = file === 'tests/unit/dock.test.ts' && isPlaceholderFailure(error) &&
    (error.missingFeature === 'clampDockPosition' || error.missingFeature === 'tuckFor');
  if (plannedFeatureFailure || dockFailure) {
    return { ...failure, label: 'feature missing', detail: `${error.missingFeature}: ${error.message}` };
  }
  if (brokerAssertion || toolFailure) {
    return { ...failure, label: 'feature missing' };
  }
  if (runnerError.exitCode !== undefined && stderr.trim()) failure.detail = stderr.trim();
  return failure;
}

async function checkFile(file: string): Promise<Failure[]> {
  if (!statSync(file, { throwIfNoEntry: false })?.isFile()) {
    return [{ name: '(file)', label: 'harness error', detail: 'Required test file is missing' }];
  }

  const results: TestResult[] = [];
  let stderr = '';
  let testCount = 0;
  const events: AsyncIterable<TestEvent> = run({ files: [file] });
  for await (const event of events) {
    if (event.type === 'test:stderr') {
      stderr += event.data.message;
    } else if (event.type === 'test:pass' || event.type === 'test:fail') {
      results.push(event);
    } else if (event.type === 'test:summary' && event.data.file) {
      testCount = event.data.counts.tests;
    }
  }
  const failures: Failure[] = [];
  for (const event of results) {
    const { name, skip, todo } = event.data;
    if (file === 'tests/e2e/record.test.ts' && name === ffmpegExportTest &&
        event.type === 'test:pass' && skip === ffmpegSkipReason && !todo) {
      row(file, name, 'skip', ffmpegSkipReason);
      continue;
    }
    if (skip || todo) {
      const reason = skip || todo;
      const detail = `Required test was skipped${typeof reason === 'string' ? `: ${reason}` : ''}`;
      failures.push({ name, label: 'harness error', detail });
    } else if (event.type === 'test:fail') {
      const error: TestError = event.data.details.error;
      // The individual failures already account for their enclosing suite.
      if (error.failureType === 'subtestsFailed' && !error.signal &&
          (error.exitCode === undefined || error.exitCode === 1)) continue;
      failures.push(classify(file, name, error, stderr));
    }
  }
  if (failures.length === 0 && testCount === 0) {
    failures.push({ name: '(file)', label: 'harness error', detail: 'No tests ran' });
  }
  if (stderr && (e2eFiles.has(file) || failures.some(({ label }) => label === 'harness error'))) {
    process.stderr.write(stderr);
  }
  return failures;
}

function row(...cells: string[]) {
  console.log(`| ${cells.map((cell) => cell.replaceAll('|', '\\|').replace(/\s+/g, ' ').trim()).join(' | ')} |`);
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    'allow-passes': { type: 'boolean' },
    'ci-unit': { type: 'boolean' },
    g1: { type: 'boolean' },
    g2: { type: 'boolean' },
    g3: { type: 'boolean' },
    g4: { type: 'boolean' },
    g5: { type: 'boolean' },
    'e2e-file': { type: 'string' },
    'g1-file': { type: 'string' },
    'retry-e2e': { type: 'boolean' },
  },
});
const singleG1File = values['g1-file'];
const singleE2eFile = singleG1File ?? values['e2e-file'];
const gates = (['g1', 'g2', 'g3', 'g4', 'g5'] as const).filter((gate) => values[gate]);
const gate = gates.at(-1);
const strict = gate !== undefined || singleE2eFile !== undefined;
const retryE2e = values['retry-e2e'];
const allowPasses = strict || values['ci-unit'] || values['allow-passes'];
if ([...gates, singleG1File !== undefined, values['e2e-file'] !== undefined]
  .filter(Boolean).length > 1) throw new Error('Choose one gate');
if (strict && (values['ci-unit'] || positionals.length)) {
  throw new Error(gate ? `--${gate} always runs the full gate` : 'Choose one e2e file');
}
if (retryE2e && gate === undefined) throw new Error('--retry-e2e requires a full gate');
if (singleE2eFile !== undefined && singleE2eFile !== harnessSmokeFile &&
    !(singleG1File === undefined ? e2eFiles : g1E2eFiles).has(singleE2eFile)) {
  throw new Error(`Unknown gate e2e file: ${singleE2eFile}`);
}
const allFiles = [...unitFiles.keys(), ...e2eFiles];
const g1Files = [...g1UnitFiles.keys(), ...g1E2eFiles];
const g2Files = [...g1Files, ...g2UnitFiles.keys(), ...g2E2eFiles];
const g3Files = [...g2Files, ...g3UnitFiles.keys(), ...g3E2eFiles];
const gateFiles = {
  g1: g1Files,
  g2: g2Files,
  g3: g3Files,
  g4: [...g3Files, ...g4UnitFiles.keys(), ...g4E2eFiles],
  g5: allFiles,
};
const files = positionals.length ? [...new Set(positionals)] :
  values['ci-unit'] ? [...unitFiles.keys()] : gateFiles[gate ?? 'g5'];
for (const file of files) {
  if (!allFiles.includes(file)) throw new Error(`Unknown gate file: ${file}`);
}

if (values['ci-unit']) {
  const baselineFiles = globSync('tests/unit/*.test.ts').filter((file) => !unitFiles.has(file));
  if (!baselineFiles.length) throw new Error('No Phase 0 unit tests found');
  const baseline = spawnSync(process.execPath, ['--test', ...baselineFiles], { stdio: 'inherit' });
  if (baseline.error) console.error(baseline.error);
  if (baseline.status !== 0) process.exitCode = 1;
}

const checkHarness = allowPasses && !values['ci-unit'] && !positionals.length && !retryE2e;
let checkedFiles = checkHarness ? [...files, harnessSmokeFile] : files;
if (singleE2eFile !== undefined) checkedFiles = [singleE2eFile];
if (retryE2e) checkedFiles = files.filter((file) => !e2eFiles.has(file));
row('Test file', allowPasses ? 'Test' : 'Failure', 'Classification', 'Details');
row('---', '---', '---', '---');
for (const file of checkedFiles) {
  const failures = await checkFile(file);
  if (failures.length === 0) {
    if (allowPasses) {
      row(file, '(file)', 'pass', '');
    } else {
      row(file, '(file)', 'harness error', 'Gate file passed unexpectedly');
      process.exitCode = 1;
    }
  }
  for (const { name, label, detail } of failures) {
    row(file, name, label, detail);
    const plannedUnit = g3UnitFiles.has(file) || g4UnitFiles.has(file) || g5UnitFiles.has(file);
    if (strict || label === 'harness error' || (values['ci-unit'] && !plannedUnit)) process.exitCode = 1;
  }
}
if (retryE2e) {
  const runner = fileURLToPath(new URL('./e2e-ci.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [runner, `--${gate}`, '--retry'], { stdio: 'inherit' });
  if (result.error) console.error(result.error);
  if (result.status !== 0) process.exitCode = 1;
}
