/**
 * Scripted benchmark: an Agent does the quiz by script, and every latency target is measured from the
 * MCP client's side. Writes evidence/benchmark-scripted.json. Exits 1 when a target is missed.
 */
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { currentPlatform, recordEvidence } from '../scripts/evidence.ts';
import { benchmarkMachine, evidenceChecks, requirementFailures } from '../scripts/g6-checks.ts';
import { createSpace } from '../tests/e2e/g1-tools.ts';
import { content, textBlock } from '../tests/e2e/g2-tools.ts';
import { withHarness } from '../tests/e2e/harness.ts';
import { quizQuestions, startQuizSite } from './quiz-site.ts';
import { summarize } from './statistics.ts';

const item = 'benchmark-scripted';
const { values } = parseArgs({ options: { short: { type: 'boolean', default: false }, out: { type: 'string' } } });
if (values.short && (!values.out || resolve(values.out) === resolve('evidence'))) {
  console.error('--short needs --out with another directory than evidence: so few samples are no evidence for the gate.');
  process.exit(2);
}
// The first samples and tasks only warm up the browser and are left out.
const size = values.short ? { samples: 2, warmUp: 1, tasks: 1, warmUpTasks: 0 }
  : { samples: 50, warmUp: 10, tasks: 10, warmUpTasks: 2 };

function evidenceSource(env = process.env) {
  return env.GITHUB_RUN_ID ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`
    : `npm run benchmark${values.short ? ' -- --short --out DIR' : ''}`;
}

const { measurements, browserVersion } = await withHarness({}, async (harness) => {
  const quiz = await startQuizSite();
  try {
    const { tabId } = await createSpace(harness, 0, 'Benchmark', quiz.practiceUrl);

    /** Calls a tool as an MCP client and returns its time and reply. A tool error ends the benchmark. */
    async function timed(tool: string, args: Record<string, unknown> = {}) {
      const start = performance.now();
      try {
        const reply = await harness.callToolReply(0, tool, args);
        const ms = performance.now() - start;
        content(reply);
        return { ms, reply };
      } catch (cause) {
        throw new Error(`${tool} ${JSON.stringify(args)} failed after ${Math.round(performance.now() - start)} ms`, { cause });
      }
    }
    const onTab = (tool: string, args: Record<string, unknown> = {}) => timed(`browser_${tool}`, { tabId, ...args });
    const click = (target: string) => onTab('click', { target, button: 'left', clickCount: 1 });

    /** `prepare` runs before each sample and is not timed. */
    async function measure(sample: () => Promise<{ ms: number }>, prepare?: () => Promise<unknown>) {
      const times: number[] = [];
      while (times.length < size.warmUp + size.samples) {
        await prepare?.();
        times.push((await sample()).ms);
      }
      return summarize(times, size.warmUp);
    }

    const clicks: number[] = [];
    const navigatingClicks: number[] = [];
    const tasks: number[] = [];
    while (tasks.length < size.warmUpTasks + size.tasks) {
      const { url, record } = quiz.newRun();
      await onTab('navigate', { url: `${url}round/1` });
      const start = performance.now();
      for (const { answer } of quizQuestions) {
        clicks.push((await click(`input[value="${answer}"]`)).ms);
        await onTab('wait', { text: 'Answer noted.' });
        const next = await click('#next');
        assert.equal(JSON.parse(textBlock(next.reply)).navigated, true, 'The Next button should load a new page');
        navigatingClicks.push(next.ms);
      }
      tasks.push(performance.now() - start);
      assert.equal(record.reached.length, quizQuestions.length, 'The script should reach every checkpoint');
    }

    // The extension answers spaces_list from memory, so all of its time is overhead.
    const overheadMs = await measure(() => timed('spaces_list'));

    await onTab('navigate', { url: `${quiz.newRun().url}round/1` });
    const snapshotMs = await measure(() => onTab('snapshot'));
    const screenshotMs = await measure(() => onTab('screenshot', { format: 'png' }));

    await onTab('navigate', { url: quiz.practiceUrl });
    // The page is told to show the text once the wait is on its way, so the wait has to look again.
    const waitMs = await measure(async () => {
      const wait = onTab('wait', { text: 'Ready to play' });
      const [waited] = await Promise.all([wait, onTab('evaluate', { expression: 'getReady()' })]);
      return waited;
    }, () => onTab('evaluate', { expression: 'document.querySelector("#ready").hidden = true' }));
    const typeMs = await measure(
      () => onTab('type', { target: 'input[name=player]', text: 'Ada Lovelace' }),
      () => onTab('evaluate', { expression: 'document.querySelector("input[name=player]").value = ""' }),
    );

    const { product } = await harness.browser.send<{ product: string }>('Browser.getVersion');
    const warmUpClicks = size.warmUpTasks * quizQuestions.length;
    return {
      browserVersion: product,
      measurements: {
        overheadMs,
        clickMs: summarize(clicks, warmUpClicks),
        navigatingClickMs: summarize(navigatingClicks, warmUpClicks),
        waitMs, snapshotMs, typeMs, screenshotMs,
        taskMs: summarize(tasks, size.warmUpTasks),
      },
    };
  } finally {
    await quiz.stop();
  }
});

const { targets } = evidenceChecks.get(item)!;
console.table(Object.fromEntries(Object.entries(measurements).map(([name, measured]) =>
  [name, { ...measured, target: targets![name] }])));
const failures = requirementFailures(item, measurements);
const file = recordEvidence({
  item, verdict: failures.length ? 'fail' : 'pass', browserVersion, measurements, source: evidenceSource(),
}, { directory: values.out });
console.log(`${browserVersion}, ${file}`);
const { machine } = currentPlatform();
if (machine !== benchmarkMachine) console.log(`Not valid for the gate: this machine is "${machine}", not "${benchmarkMachine}".`);
for (const failure of failures) console.log(`Missed: ${failure}`);
if (failures.length) process.exitCode = 1;
