import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { privateWords } from '../../scripts/evidence.ts';
import { parseEvidence, requirementFailures } from '../../scripts/g6-checks.ts';

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
const credential = 'sk-ant-test-0123456789-abcdefghijklmnop';

function running(pid: number) {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  // A zombie has ended; only its parent has not noticed yet.
  return process.platform !== 'linux' || !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, 'utf8'));
}

/** Runs the benchmark with the fake Agent, and checks what must hold however the run ends. */
async function runAgentBenchmark(scenario: string, args: string[] = [], during?: (runner: number, report: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'agent-benchmark-'));
  let pids: number[] = [];
  try {
    const claude = join(directory, 'claude');
    const report = join(directory, 'report.json');
    const evidenceDirectory = join(directory, 'evidence');
    const transcripts = join(directory, 'transcripts');
    // The settings of the person who starts it must not reach the Agent.
    const home = join(directory, 'home');
    await mkdir(join(home, '.claude'), { recursive: true });
    await writeFile(join(home, '.claude/settings.json'), '{}');
    await writeFile(claude, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(path('fake-claude.ts'))} ${scenario} ${quote(report)} "$@"\n`, { mode: 0o755 });

    const command = spawn(process.execPath, [
      path('../../bench/agent.ts'), '--claude', claude, '--out', evidenceDirectory, '--transcripts', transcripts, ...args,
    ], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env, HOME: home, ANTHROPIC_API_KEY: credential, PERSONAL_SETTING: 'private', CLAUDE_CODE_OAUTH_TOKEN: 'private',
        GITHUB_EVENT_NAME: 'workflow_dispatch', E2E_LOG_DIR: join(directory, 'logs'),
      },
    });
    const ended = Promise.all([text(command.stdout), text(command.stderr), once(command, 'close')]);
    await during?.(command.pid!, report);
    const [output, errors, [status]] = await ended;
    const shown = output + errors;
    assert.ok(existsSync(report), shown);
    const seen = JSON.parse(await readFile(report, 'utf8'));
    pids = seen.pids;

    assert.deepEqual(seen.pids.filter(running), [], `Processes of the Agent are left\n${shown}`);
    const kept = existsSync(transcripts) ? await readdir(transcripts) : [];
    const transcript = kept.length ? await readFile(join(transcripts, kept[0], 'output.jsonl'), 'utf8') : undefined;
    const agentErrors = kept.length ? await readFile(join(transcripts, kept[0], 'errors.txt'), 'utf8') : undefined;
    const [file] = existsSync(evidenceDirectory) ? await readdir(evidenceDirectory) : [];
    const written = file && await readFile(join(evidenceDirectory, file), 'utf8');
    for (const place of [output, errors, transcript, agentErrors, written, JSON.stringify([seen.args, seen.mcpServers])]) {
      assert.ok(!place?.includes(credential), 'The credential is in the output, the transcript, the evidence or an argument');
    }
    let measurements: Record<string, unknown> = {};
    let verdict: string | undefined;
    if (written) {
      const { evidence, refused } = parseEvidence('benchmark-agent', JSON.parse(written), privateWords());
      assert.ok(evidence, refused);
      ({ measurements, verdict } = evidence);
    }
    return { shown: `${shown}${agentErrors ?? ''}`, status, seen, transcript, agentErrors, measurements, verdict };
  } finally {
    // A failed test must not leave them either.
    for (const pid of pids.filter(running)) process.kill(pid, 'SIGKILL');
    await rm(directory, { recursive: true, force: true });
  }
}

test('an Agent that reaches every checkpoint is measured, whatever it says', async () => {
  const { shown, status, seen, transcript, measurements, verdict } = await runAgentBenchmark('success');
  assert.equal(measurements.outcome, 'finished', shown);
  assert.equal(measurements.checkpoints, 10, shown);
  assert.equal(measurements.model, 'claude-sonnet-5-6');
  assert.equal(measurements.claudeCode, '2.1.357');
  assert.ok(measurements.wallTimeMs as number > 0);
  assert.ok(measurements.turns as number > 30);
  assert.ok(measurements.costUsd as number > 0);
  // Speed is not judged here: a slow machine still ends in valid evidence.
  const missed = requirementFailures('benchmark-agent', measurements as never);
  assert.deepEqual([verdict, status], missed.length ? ['fail', 1] : ['pass', 0], shown);
  assert.match(transcript!, /I could not finish the quiz/);

  const { options, env, mcpServers, files } = seen;
  assert.deepEqual(Object.keys(mcpServers), ['browser-pact']);
  assert.deepEqual(options, {
    print: true, bare: true, restricted: true, 'strict-mcp-config': true, 'disable-slash-commands': true, 'no-chrome': true,
    'no-session-persistence': true, verbose: true, 'include-partial-messages': true, 'output-format': 'stream-json',
    tools: '', allowedTools: 'mcp__browser-pact__*', 'permission-mode': 'dontAsk', model: 'claude-sonnet-5-6',
    'max-budget-usd': '0.75', 'max-turns': '80', 'mcp-config': options['mcp-config'],
  });
  assert.equal(env.ANTHROPIC_API_KEY, credential);
  assert.equal(env.CLAUDE_CODE_MCP_ALLOWLIST_ENV, '1');
  assert.deepEqual([env.PERSONAL_SETTING, env.CLAUDE_CODE_OAUTH_TOKEN], [undefined, undefined]);
  assert.ok(env.CLAUDE_CONFIG_DIR.startsWith(env.HOME) && !env.HOME.includes('agent-benchmark-'), env.HOME);
  assert.deepEqual(files, [], 'The Agent starts in an empty folder');
});

test('an Agent that only claims success fails', async () => {
  const { shown, status, transcript, measurements, verdict } = await runAgentBenchmark('false-claim');
  assert.deepEqual([measurements.outcome, measurements.checkpoints, verdict, status], ['finished', 1, 'fail', 1], shown);
  assert.match(shown, /checkpoints must be 10/);
  assert.match(transcript!, /reached all 10 checkpoints/);
});

test('the time limit ends an Agent that does not stop when asked', async () => {
  const { shown, status, measurements, verdict } = await runAgentBenchmark('hang', ['--max-seconds', '6']);
  assert.deepEqual([measurements.outcome, verdict, status], ['time limit', 'fail', 1], shown);
  const wallTimeMs = measurements.wallTimeMs as number;
  assert.ok(wallTimeMs >= 6_000 && wallTimeMs < 12_000, `${wallTimeMs}`);
  assert.ok(measurements.costAtLeastUsd as number > 0);
  assert.equal(measurements.costUsd, undefined, 'A cost that the command did not report is not presented as the cost');
});

test('a run that the command ends at its own budget fails', async () => {
  const { shown, status, measurements, verdict } = await runAgentBenchmark('budget');
  assert.deepEqual([measurements.outcome, measurements.costUsd, verdict, status], ['cost limit', 0.76, 'fail', 1], shown);
});

test('the runner ends an Agent that passes the cost limit without stopping', async () => {
  const { shown, status, measurements, verdict } = await runAgentBenchmark('overspend');
  assert.deepEqual([measurements.outcome, verdict, status], ['cost limit', 'fail', 1], shown);
  const cost = measurements.costAtLeastUsd as number;
  assert.ok(cost >= 1 && cost < 25, `${cost}`);
  const late = await runAgentBenchmark('late-cost');
  assert.deepEqual([late.measurements.outcome, late.measurements.costUsd], ['cost limit', 1.5], late.shown);
  assert.ok(late.measurements.wallTimeMs as number < 30_000, 'It is stopped at once, not at the time limit');
});

test('a crash fails, keeps a clean transcript and leaves no helper behind', async () => {
  const { shown, status, seen, agentErrors, measurements, verdict } = await runAgentBenchmark('crash');
  assert.equal(seen.pids.length, 4);
  assert.deepEqual([measurements.outcome, measurements.checkpoints, verdict, status], ['crashed', 0, 'fail', 1], shown);
  assert.match(agentErrors!, /failed with the key \[credential\]/);
});

test('output that is not in the format of the command ends the run', async () => {
  const { shown, status, transcript, measurements, verdict } = await runAgentBenchmark('malformed');
  assert.deepEqual([measurements.outcome, verdict, status], ['malformed output', 'fail', 1], shown);
  assert.match(transcript!, /Unexpected text with the key \[credential\]/);
});

test('an Agent with any other tool, or of another model, is stopped', async () => {
  const extra = await runAgentBenchmark('extra-tool');
  assert.deepEqual([extra.measurements.outcome, extra.verdict, extra.status], ['wrong setup', 'fail', 1], extra.shown);
  assert.match(extra.shown, /Bash/);
  const other = await runAgentBenchmark('other-model');
  assert.deepEqual([other.measurements.outcome, other.measurements.model], ['other model', 'claude-haiku-5-5'], other.shown);
});

/** Every process below the runner, with those that left its process group. */
function descendants(runner: number) {
  const rows = execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' }).trim().split('\n')
    .map((line) => line.trim().split(/\s+/).map(Number));
  const found = new Set([runner]);
  for (let size = 0; size !== found.size;) {
    size = found.size;
    for (const [pid, parent] of rows) if (found.has(parent)) found.add(pid);
  }
  return [...found];
}

async function assertPortsFree() {
  for (const [name, fallback] of [['E2E_SITE_PORT', 8765], ['E2E_FILES_PORT', 8766], ['E2E_EXTRA_PORT', 8767], ['E2E_EXTRA_PORT_2', 8768]] as const) {
    const server = createServer().listen(Number(process.env[name] ?? fallback), '127.0.0.1');
    await once(server, 'listening');
    server.close();
    await once(server, 'close');
  }
}

for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGKILL'] as const) {
  test(`${signal} to the runner in the middle of a run leaves no process behind`, async () => {
    let started: number[] = [];
    const { shown, status, verdict } = await runAgentBenchmark('hang', [], async (runner, report) => {
      const start = performance.now();
      while (!existsSync(`${report}.hanging`)) {
        if (performance.now() > start + 60_000) process.kill(runner, 'SIGKILL');
        assert.ok(performance.now() < start + 60_000, 'The Agent should start');
        await delay(50);
      }
      started = descendants(runner);
      // The Agent, its MCP server and its guard, Chrome, the Broker and the harness's MCP server.
      assert.ok(started.length > 6, `${started}`);
      process.kill(runner, signal);
      const deadline = performance.now() + 20_000;
      while (started.some(running) && performance.now() < deadline) await delay(100);
    });
    const left = started.filter(running);
    for (const pid of left) process.kill(pid, 'SIGKILL');
    assert.deepEqual(left, [], shown);
    await assertPortsFree();
    assert.equal(verdict, undefined, 'A run that was stopped is no evidence');
    if (signal === 'SIGKILL') return;
    assert.equal(status, 1, shown);
    assert.match(shown, /interrupted/);
  });
}
