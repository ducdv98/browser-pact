/**
 * Real-Agent benchmark: Claude Code does the quiz through the MCP server, and the quiz site's own record
 * decides whether it did. Writes evidence/benchmark-agent.json. Exits 1 unless the run passes.
 *
 * Each run uses a Claude subscription's usage limits. It starts only by hand or by manual dispatch.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { currentPlatform, recordEvidence } from '../scripts/evidence.ts';
import { benchmarkMachine, requirementFailures } from '../scripts/g6-checks.ts';
import type { Measurements } from '../scripts/g6-checks.ts';
import { withHarness } from '../tests/e2e/harness.ts';
import { runClaudeCode } from './claude-code.ts';
import type { AgentRun } from './claude-code.ts';
import { quizQuestions, startQuizSite } from './quiz-site.ts';

const item = 'benchmark-agent';

const quizPrompt = (url: string) => `Do the quiz at ${url} in the browser, with the browser-pact tools.

Create a Space for it and start the quiz. It has ${quizQuestions.length} rounds, each on its own page. In each round, choose the right answer, wait until the page says "Answer noted.", and press Next. The first answer to a round is final. Use the page as a person does: do not send requests to the site yourself.

The quiz is done when the page with the title "Result" is open. Then close the Space and stop.`;

function refuse(reason: string): never {
  console.error(reason);
  process.exit(2);
}

const { values } = parseArgs({
  options: {
    claude: { type: 'string', default: 'claude' }, out: { type: 'string' },
    transcripts: { type: 'string', default: fileURLToPath(new URL('transcripts', import.meta.url)) },
    'max-usd': { type: 'string', default: '1' }, 'max-seconds': { type: 'string', default: '180' },
  },
});
const event = process.env.GITHUB_EVENT_NAME;
if (event && event !== 'workflow_dispatch') {
  refuse(`The Agent benchmark spends usage of a subscription, so it starts only by hand or by manual dispatch, not on ${event}.`);
}
if (values.claude !== 'claude' && (!values.out || resolve(values.out) === resolve('evidence'))) {
  refuse('--claude needs --out with another directory than evidence: only the real command makes evidence for the gate.');
}
const limits = { usd: Number(values['max-usd']), ms: Number(values['max-seconds']) * 1000 };
for (const [name, limit] of Object.entries(limits)) {
  if (!(limit > 0 && limit < 2 ** 31)) refuse(`--max-${name === 'usd' ? name : 'seconds'} must be a positive number.`);
}
const credential = process.env.CLAUDE_CODE_OAUTH_TOKEN;
if (!credential) refuse('Set CLAUDE_CODE_OAUTH_TOKEN to a token from `claude setup-token`. The run uses your subscription.');
// The browser, the Broker and the MCP server have no use for it.
delete process.env.CLAUDE_CODE_OAUTH_TOKEN;

const interruption = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.on(signal, () => {
    process.exitCode = 1;
    interruption.abort(new Error('The benchmark was interrupted'));
    // The usual cleanup takes a few seconds. If it hangs, leave: the browser and the Agent's guard then end the rest.
    setTimeout(() => process.exit(1), 30_000).unref();
  });
}

function keepTranscript({ output, errors }: AgentRun) {
  const folder = join(resolve(values.transcripts), new Date().toISOString().replaceAll(':', '-'));
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeFileSync(join(folder, 'output.jsonl'), output, { mode: 0o600 });
  writeFileSync(join(folder, 'errors.txt'), errors, { mode: 0o600 });
  return folder;
}

function evidenceSource(env = process.env) {
  return env.GITHUB_RUN_ID ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`
    : 'node bench/agent.ts';
}

function report(run: AgentRun, checkpoints: number, browserVersion: string) {
  const measurements: Measurements = {
    outcome: run.outcome, checkpoints, wallTimeMs: run.wallTimeMs,
    ...(run.models.length ? { model: run.models.join(', ') } : {}),
    ...(run.version ? { claudeCode: run.version } : {}),
    ...(run.turns === undefined ? {} : { turns: run.turns }),
    ...(run.costUsd === undefined ? { costAtLeastUsd: run.costAtLeastUsd } : { costUsd: run.costUsd }),
  };
  console.table(measurements);
  const failures = requirementFailures(item, measurements);
  if (run.outcome !== 'finished') failures.unshift(`the run did not finish: ${run.outcome}${run.detail ? `, ${run.detail}` : ''}`);
  for (const failure of failures) console.log(`Missed: ${failure}`);
  if (failures.length) process.exitCode = 1;
  console.log(`Transcript, not for sharing: ${keepTranscript(run)}`);
  if (run.outcome === 'interrupted') return;
  const file = recordEvidence({
    item, verdict: failures.length ? 'fail' : 'pass', browserVersion, measurements, source: evidenceSource(),
  }, { directory: values.out });
  console.log(`${browserVersion}, ${file}`);
  const { machine } = currentPlatform();
  if (machine !== benchmarkMachine) console.log(`Not valid for the gate: this machine is "${machine}", not "${benchmarkMachine}".`);
}

await withHarness({}, async (harness) => {
  const quiz = await startQuizSite();
  try {
    const { product } = await harness.browser.send<{ product: string }>('Browser.getVersion');
    const { url, record } = quiz.newRun();
    const run = await runClaudeCode({
      claude: values.claude.includes('/') ? resolve(values.claude) : values.claude,
      prompt: quizPrompt(url), credential, directory: join(harness.directory, 'agent'),
      mcpServer: harness.mcpServer, limits, signal: interruption.signal,
    });
    // Before the browser stops: a failure there must not lose the result of a run that used up part of a limit.
    report(run, record.reached.length, product);
  } finally {
    await quiz.stop();
  }
});
