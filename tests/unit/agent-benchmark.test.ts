import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createSpendMeter, setupProblem } from '../../bench/claude-code.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));

/** Only for calls that must be refused before anything starts. `false` is never a real Agent. */
function refused(args: string[], env: NodeJS.ProcessEnv) {
  const { status, stderr } = spawnSync(process.execPath, ['bench/agent.ts', '--claude', 'false', ...args], {
    cwd: root, encoding: 'utf8', timeout: 20_000,
    env: { PATH: process.env.PATH, CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-test', ...env },
  });
  assert.equal(status, 2, stderr);
  assert.ok(!stderr.includes('sk-ant-test'), stderr);
  return stderr;
}

test('the Agent benchmark starts only by hand or by manual dispatch', () => {
  for (const event of ['pull_request', 'pull_request_target', 'push', 'schedule', 'workflow_run']) {
    assert.match(refused(['--out', '/nowhere'], { GITHUB_EVENT_NAME: event }), /by hand or by manual dispatch/, event);
  }
});

test('only a maintainer starts the hosted run of the Agent benchmark, and only its last step but one sees the token', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/agent-benchmark.yml', import.meta.url), 'utf8');
  assert.match(workflow, /^on:\n  workflow_dispatch:\n\npermissions:/m);
  assert.match(workflow, /if: github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /environment: agent-benchmark/);
  assert.equal(workflow.match(/secrets\./g)?.length, 1);
  assert.match(workflow, /secrets\.CLAUDE_CODE_OAUTH_TOKEN \}\}\n(?: +E2E_.*\n)+ +run: node bench\/agent\.ts/);
  assert.match(workflow, /claude-code@\d+\.\d+\.\d+\n/);
  // The transcript must not become public.
  assert.deepEqual([...workflow.matchAll(/^ +path: (.+)$/gm)].map(([, path]) => path), ['${{ runner.temp }}/benchmark/benchmark-agent.json']);
  for (const [, version] of workflow.matchAll(/uses: \S+@(\S+)/g)) assert.match(version, /^[0-9a-f]{40}$/);
});

test('the Agent benchmark needs a credential from the environment', () => {
  assert.match(refused(['--out', '/nowhere'], { CLAUDE_CODE_OAUTH_TOKEN: '' }), /CLAUDE_CODE_OAUTH_TOKEN/);
});

test('another command than claude cannot write into the evidence of the gate', () => {
  for (const args of [[], ['--out', 'evidence']]) assert.match(refused(args, {}), /--claude needs --out/);
});

test('limits must be positive numbers', () => {
  for (const args of [['--max-usd', '0'], ['--max-usd', 'none'], ['--max-seconds', '-1'], ['--max-seconds', 'Infinity']]) {
    assert.match(refused(['--out', '/nowhere', `${args[0]}=${args[1]}`], {}), /positive number/);
  }
});

test('git ignores the transcripts of failed runs', () => {
  assert.equal(execFileSync('git', ['check-ignore', 'bench/transcripts/run/output.jsonl'], { cwd: root, encoding: 'utf8' }).trim(),
    'bench/transcripts/run/output.jsonl');
});

test('spend counts each response once, at the prices of its token kinds', () => {
  const meter = createSpendMeter();
  const near = (wanted: number) => assert.ok(Math.abs(meter.usd - wanted) < 1e-9, `${meter.usd} is not ${wanted}`);
  meter.add('a', { input_tokens: 1_000_000, output_tokens: 1 });
  near(2 + 0.00001);
  // The final count replaces the placeholder, and what it leaves out stays.
  meter.add('a', { output_tokens: 100_000 });
  near(3);
  meter.add('a', { input_tokens: 1_000_000, output_tokens: 1 });
  near(3);
  meter.add('b', { cache_read_input_tokens: 1_000_000, cache_creation_input_tokens: 1_000_000 });
  near(3 + 0.1 + 2.5);
  meter.add('c', {
    cache_creation_input_tokens: 1_000_000,
    cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 1_000_000 },
  });
  near(3 + 0.1 + 2.5 + 4);
});

test('only a session with the browser-pact tools and nothing else is accepted', () => {
  const session = {
    tools: ['mcp__browser-pact__browser_click'], mcp_servers: [{ name: 'browser-pact', status: 'connected' }], plugins: [],
  };
  assert.equal(setupProblem(session), undefined);
  // Claude Code keeps this one, which only ends the conversation, while any other tool is there.
  assert.equal(setupProblem({ ...session, tools: [...session.tools, 'EndConversation'] }), undefined);
  assert.match(setupProblem({ ...session, tools: [] })!, /no browser-pact tool/);
  assert.match(setupProblem({ ...session, tools: ['EndConversation'] })!, /no browser-pact tool/);
  for (const tool of ['Bash', 'Read', 'WebFetch', 'mcp__other__browser_click', 'mcp__browser-pact-2__x']) {
    assert.match(setupProblem({ ...session, tools: [...session.tools, tool] })!, new RegExp(tool));
  }
  assert.match(setupProblem({ ...session, mcp_servers: [{ name: 'browser-pact', status: 'failed' }] })!, /failed/);
  assert.match(setupProblem({ ...session, mcp_servers: [...session.mcp_servers, { name: 'mail', status: 'connected' }] })!, /mail/);
  assert.match(setupProblem({ ...session, plugins: [{ name: 'helper' }] })!, /helper/);
  assert.match(setupProblem({ ...session, plugins: [{ name: 'helper', source: 'helper@market' }] })!, /helper/);
  assert.equal(setupProblem({ ...session, plugins: [{ name: 'own', source: 'own@builtin' }] }), undefined);
});
