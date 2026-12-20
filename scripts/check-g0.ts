import { spawnSync } from 'node:child_process';
import { globSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { run } from 'node:test';
import type { TestEvent } from 'node:test/reporters';
import { parseArgs } from 'node:util';
import { g1E2eFiles, g1UnitFiles } from './g1-files.ts';

const placeholderToolError = 'INTERNAL: Not implemented in this build.';
const placeholderBrokerAssertion = 'Not implemented in this build. The broker did not serve its socket.';

type TestError = Error & {
  code?: string;
  exitCode?: number;
  failureType?: string;
  signal?: string;
  placeholderReply?: boolean;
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

  const plannedModule = g1UnitFiles.get(file);
  if (plannedModule) {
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
  const brokerAssertion = file === 'tests/unit/broker.test.ts' &&
    error.code === 'ERR_ASSERTION' && error.message === placeholderBrokerAssertion;
  const toolFailure = g1E2eFiles.has(file) && error.placeholderReply &&
    (error.code === 'ERR_ASSERTION' || error.message.includes(placeholderToolError));
  if (brokerAssertion || toolFailure) {
    return { ...failure, label: 'feature missing' };
  }
  if (runnerError.exitCode !== undefined && stderr.trim()) failure.detail = stderr.trim();
  return failure;
}

async function checkFile(file: string): Promise<Failure[]> {
  if (!statSync(file, { throwIfNoEntry: false })?.isFile()) {
    return [{ name: '(file)', label: 'harness error', detail: 'G1 file is missing' }];
  }

  const results: TestResult[] = [];
  let stderr = '';
  const events: AsyncIterable<TestEvent> = run({ files: [file] });
  for await (const event of events) {
    if (event.type === 'test:stderr') {
      stderr += event.data.message;
    } else if (event.type === 'test:pass' || event.type === 'test:fail') {
      results.push(event);
    }
  }
  const failures: Failure[] = [];
  for (const event of results) {
    const { name, skip, todo } = event.data;
    if (skip || todo) {
      const reason = skip || todo;
      const detail = `G1 test was skipped${typeof reason === 'string' ? `: ${reason}` : ''}`;
      failures.push({ name, label: 'harness error', detail });
    } else if (event.type === 'test:fail') {
      const error: TestError = event.data.details.error;
      // The individual failures already account for their enclosing suite.
      if (error.failureType === 'subtestsFailed' && !error.signal &&
          (error.exitCode === undefined || error.exitCode === 1)) continue;
      failures.push(classify(file, name, error, stderr));
    }
  }
  if (failures.length === 0) {
    failures.push({ name: '(file)', label: 'harness error', detail: 'G1 file passed unexpectedly' });
  }
  if (stderr && (g1E2eFiles.has(file) || failures.some(({ label }) => label === 'harness error'))) {
    process.stderr.write(stderr);
  }
  return failures;
}

function row(...cells: string[]) {
  console.log(`| ${cells.map((cell) => cell.replaceAll('|', '\\|').replace(/\s+/g, ' ').trim()).join(' | ')} |`);
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { 'ci-unit': { type: 'boolean' } },
});
const allFiles = [...g1UnitFiles.keys(), ...g1E2eFiles];
const files = positionals.length ? [...new Set(positionals)] : values['ci-unit'] ? [...g1UnitFiles.keys()] : allFiles;
for (const file of files) {
  if (!allFiles.includes(file)) throw new Error(`Unknown G1 file: ${file}`);
}

if (values['ci-unit']) {
  const baselineFiles = globSync('tests/unit/*.test.ts').filter((file) => !g1UnitFiles.has(file));
  if (!baselineFiles.length) throw new Error('No Phase 0 unit tests found');
  const baseline = spawnSync(process.execPath, ['--test', ...baselineFiles], { stdio: 'inherit' });
  if (baseline.error) console.error(baseline.error);
  if (baseline.status !== 0) process.exitCode = 1;
}

row('G1 file', 'Failure', 'Classification', 'Details');
row('---', '---', '---', '---');
for (const file of files) {
  for (const { name, label, detail } of await checkFile(file)) {
    row(file, name, label, detail);
    if (label === 'harness error') process.exitCode = 1;
  }
}
