/**
 * Runs a manual script: it sets up a scene, says what to look for, and asks the Person for a verdict on
 * each point. Start one with `npm run manual -- NAME`.
 *
 * To add one, write tests/e2e/NAME.manual.ts that exports a ManualScript as its default. Its item is
 * manual-NAME, or NAME for gnome-session, a check in scripts/g6-checks.ts. Use withManualHarness() for a browser with the extension.
 */
import { execFileSync } from 'node:child_process';
import { globSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { codeChanged, currentPlatform, recordEvidence } from '../../scripts/evidence.ts';
import { evidenceChecks, fromSystem } from '../../scripts/g6-checks.ts';
import { withHarness } from './harness.ts';

export interface Operator {
  /**
   * Asks for the verdict on a point, and returns it. The scene, if given, repeats until the Person answers; its signal says
   * that they did. The state, if given, is what the script can see itself: it is shown at each change and
   * never replaces the verdict.
   */
  check(
    point: string, scene?: (answered: AbortSignal) => Promise<unknown>, state?: () => Promise<string>,
  ): Promise<'pass' | 'fail'>;
  /**
   * What was tested, for the evidence. withManualHarness() names its browser. A script that tests an installed
   * release names the commit of that release; otherwise it is the checkout.
   */
  tested(subject: { browserVersion?: string; commit?: string }): void;
  print(line: string): void;
  /** Records a verdict that needs no Person, and shows what the script saw. */
  measured(point: string, passed: boolean, seen: string): void;
  /** Waits until the Person wants to go on, for example after a warning. */
  proceed(): Promise<void>;
}

export interface ManualScript {
  /** The check in scripts/g6-checks.ts that the evidence is for. */
  item: string;
  title: string;
  /** What the Person should see or feel, by the name of each point. Every point needs a verdict. */
  points: Record<string, string>;
  /** Why the script cannot run here. Asked before anything else happens. */
  problem?(): string | undefined;
  run(operator: Operator): Promise<void>;
}

/** The commit, and whether the code differs from it. */
function checkoutState() {
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  return codeChanged(head) ? `${head}-dirty` : head;
}

class Stopped extends Error {}

/** Writes the evidence when every point has a verdict. Any other end leaves no evidence at all. */
export async function runManualScript(script: ManualScript, name: string, {
  ask, stop, build = () => {}, print = console.log, directory = join(process.cwd(), 'evidence'),
  repeatMs = 1_500, stateMs = 200,
}: {
  /** Undefined means that the Person stopped. The signal ends a question whose scene broke. */
  ask(question: string, signal: AbortSignal): Promise<string | undefined>;
  /** The Person stopped, also between two questions. */
  stop?: AbortSignal;
  /** Builds what the script tests. */
  build?(): void;
  print?(line: string): void;
  directory?: string;
  /** The pause between two plays of a scene. */
  repeatMs?: number;
  /** The pause between two reads of the state. */
  stateMs?: number;
}) {
  // An earlier pass must not outlive a run that stops half way.
  rmSync(join(directory, `${script.item}.json`), { force: true });
  const names = Object.keys(script.points);
  const verdicts: Record<string, 'pass' | 'fail'> = {};
  const checkout = checkoutState();
  build();
  let browserVersion = '';
  let commit: string | undefined;

  async function answer(signal: AbortSignal) {
    while (true) {
      const text = (await ask('  Is it so? [y]es, [n]o, [q]uit: ', signal))?.trim().toLowerCase();
      if (text === undefined || text === 'q' || text === 'quit') throw new Stopped();
      if (text === 'y' || text === 'yes') return 'pass';
      if (text === 'n' || text === 'no') return 'fail';
    }
  }

  const check: Operator['check'] = async (point, scene, state) => {
    const expectation = script.points[point];
    if (stop?.aborted) throw new Stopped();
    if (!expectation) throw new Error(`${name} has no point ${point}`);
    print(`\n${names.indexOf(point) + 1}/${names.length} ${point}\n  ${expectation}`);
    const question = new AbortController();
    const answered = new AbortController();
    const pause = (ms: number) => delay(ms, undefined, { signal: answered.signal }).catch(() => undefined);
    async function play() {
      while (scene && !answered.signal.aborted) {
        await scene(answered.signal);
        await pause(repeatMs);
      }
    }
    async function watch() {
      let previous: string | undefined;
      let shown: string | undefined;
      while (state && !answered.signal.aborted) {
        // The Person may have closed the window it reads. They can still judge the point.
        const seen = await state().catch((error: Error) => `nothing (${error.message})`);
        // A value that is still changing would fill the terminal.
        if (seen === previous && seen !== shown && !answered.signal.aborted) {
          print(`  The script sees: ${seen}`);
          shown = seen;
        }
        previous = seen;
        await pause(stateMs);
      }
    }
    const watching = watch();
    const playing = play();
    try {
      return verdicts[point] = await Promise.race([
        answer(question.signal), playing.then(() => new Promise<never>(() => {})),
      ]);
    } finally {
      answered.abort();
      question.abort();
      await watching;
      // Only after an answer: a scene can hang on a paused Agent, and a Person who stops must not wait for it.
      if (verdicts[point]) await playing;
    }
  };

  function measured(point: string, passed: boolean, seen: string) {
    if (stop?.aborted) throw new Stopped();
    if (!script.points[point]) throw new Error(`${name} has no point ${point}`);
    print(`\n${names.indexOf(point) + 1}/${names.length} ${point}\n  ${script.points[point]}\n  ${passed ? 'Yes' : 'NO'}: ${seen}`);
    verdicts[point] = passed ? 'pass' : 'fail';
  }

  async function proceed() {
    const text = await ask('\nPress Enter to go on, or q and Enter to stop: ', new AbortController().signal);
    if (text === undefined || /^q(uit)?$/i.test(text.trim())) throw new Stopped();
  }

  print(`${script.title}: ${names.length} points`);
  try {
    await script.run({
      check, measured, print, proceed,
      tested(subject) {
        browserVersion = subject.browserVersion ?? browserVersion;
        commit = subject.commit ?? commit;
      },
    });
    if (stop?.aborted) throw new Stopped();
  } catch (error) {
    if (!(error instanceof Stopped)) throw error;
    print('\nStopped. Nothing is recorded.');
    return 'stopped';
  }
  const missing = names.filter((point) => !verdicts[point]);
  if (missing.length) throw new Error(`${missing.join(', ')} has no verdict`);
  if (checkoutState() !== checkout) throw new Error('The code changed during the run');
  const verdict = Object.values(verdicts).includes('fail') ? 'fail' : 'pass';
  const file = recordEvidence({
    item: script.item, verdict, browserVersion, measurements: verdicts, source: `npm run manual -- ${name}`,
  }, { directory, commit });
  print(`\n${verdict === 'pass' ? 'Passed' : 'Failed'}: ${file}`);
  return verdict;
}

/** The e2e harness with a browser the Person can see. */
export async function withManualHarness(
  operator: Operator, options: Parameters<typeof withHarness>[0], run: Parameters<typeof withHarness<void>>[1],
) {
  // The harness keeps logs of a run that throws. A Person who stops is no failure.
  let stopped: Stopped | undefined;
  await withHarness(options, async (harness) => {
    operator.tested({ browserVersion: (await harness.browser.send<{ product: string }>('Browser.getVersion')).product });
    try {
      await run(harness);
    } catch (error) {
      if (!(error instanceof Stopped)) throw error;
      stopped = error;
    }
  });
  if (stopped) throw stopped;
}

export async function loadManualScripts() {
  const directory = fileURLToPath(new URL('.', import.meta.url));
  const scripts = new Map<string, ManualScript>();
  for (const file of globSync('*.manual.ts', { cwd: directory }).sort()) {
    const { default: script } = await import(new URL(file, import.meta.url).href) as { default: ManualScript };
    scripts.set(file.replace(/\.manual\.ts$/, ''), script);
  }
  return scripts;
}

async function main() {
  const { values, positionals: [name] } = parseArgs({
    allowPositionals: true, options: { evidence: { type: 'string' } },
  });
  const scripts = await loadManualScripts();
  const script = scripts.get(name);
  if (!script) {
    console.error(`Usage: npm run manual -- NAME [--evidence FOLDER]\nNames: ${[...scripts.keys()].join(', ')}`);
    return 2;
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error('A manual script needs a Person at a terminal.');
    return 2;
  }
  const problem = script.problem?.();
  if (problem) {
    console.error(problem);
    return 2;
  }
  // The harness and its helpers read this. A Person cannot judge a headless browser.
  process.env.E2E_HEADLESS = '0';
  const { os } = currentPlatform();
  const wanted = evidenceChecks.get(script.item)?.os;
  if (!fromSystem(os, wanted)) console.log(`Note: the gate accepts this only from ${wanted}, not ${os}.`);
  if (codeChanged('HEAD')) console.log('Note: the code differs from the last commit, so the gate will not accept this.');

  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  const closed = new AbortController();
  let asking = false;
  terminal.on('SIGINT', () => {
    console.log('\nStopping…');
    terminal.close();
  });
  terminal.on('close', () => closed.abort());
  try {
    const verdict = await runManualScript(script, name, {
      directory: values.evidence,
      stop: closed.signal,
      print(line) {
        if (!asking) return console.log(line);
        // Put the line above the open question, and keep what the Person has typed.
        process.stdout.write('\r\x1b[J');
        console.log(line);
        terminal.prompt(true);
      },
      build: () => { execFileSync(process.execPath, ['scripts/build-extension.ts'], { stdio: 'inherit' }); },
      ask: async (question, signal) => {
        if (closed.signal.aborted) return undefined;
        asking = true;
        try {
          return await terminal.question(question, { signal: AbortSignal.any([signal, closed.signal]) });
        } catch (error) {
          if (closed.signal.aborted || signal.aborted) return undefined;
          throw error;
        } finally {
          asking = false;
        }
      },
    });
    return verdict === 'pass' ? 0 : 1;
  } finally {
    terminal.close();
  }
}

// The scripts import this module, so it must have loaded before main() loads them.
if (import.meta.main) {
  void main().then((status) => { process.exitCode = status; }, (error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
