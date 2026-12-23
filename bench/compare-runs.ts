/**
 * Says whether three hosted runs of the scripted benchmark agree: `npm run benchmark:compare -- DIR DIR DIR`,
 * each folder holding one benchmark-scripted.json. Exits 0 when every measure is steady, 1 when one is not, and
 * 2 when the files are not three comparable runs. A missed target is printed, but does not change the exit status.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { privateWords } from '../scripts/evidence.ts';
import { benchmarkFailures, evidenceChecks, parseEvidence, requirementFailures } from '../scripts/g6-checks.ts';
import type { Evidence } from '../scripts/g6-checks.ts';

const item = 'benchmark-scripted';
const allowedPercent = 10;

/**
 * Compares the medians of three runs, one measure at a time. The difference is the largest median less the
 * smallest, as a percentage of the smallest. A measure is steady up to and including 10%.
 * Throws when the runs are not three different runs of one commit on the benchmark machine.
 */
export function compareRuns(runs: readonly Evidence[]) {
  if (runs.length !== 3) throw new Error(`Compare three runs, not ${runs.length}`);
  for (const run of runs) {
    if (run.item !== item) throw new Error(`${run.source} is not ${item} evidence`);
    if (run.commit.endsWith('-dirty')) throw new Error(`${run.source} measured uncommitted code`);
    const failures = benchmarkFailures(run);
    if (failures.length) throw new Error(`${run.source}: ${failures.join('; ')}`);
  }
  if (new Set(runs.map(({ source }) => source)).size !== runs.length) throw new Error('Two files come from the same run');
  if (new Set(runs.map(({ commit }) => commit)).size !== 1) throw new Error('The runs measured different commits');
  return Object.keys(evidenceChecks.get(item)!.targets!).map((name) => {
    const medians = runs.map(({ measurements, source }) => {
      const measured = measurements[name];
      if (typeof measured !== 'object') throw new Error(`${source} has no median of ${name}`);
      return measured.median;
    });
    // Medians are whole microseconds, and whole numbers keep a difference of exactly 10% exact.
    const microseconds = medians.map((ms) => Math.round(ms * 1000));
    const smallest = Math.min(...microseconds);
    const difference = (Math.max(...microseconds) - smallest) * 100;
    return {
      name, medians, percent: difference ? difference / smallest : 0, steady: difference <= smallest * allowedPercent,
    };
  });
}

if (import.meta.main) {
  try {
    const words = privateWords();
    const runs = process.argv.slice(2).map((folder) => {
      const { evidence, refused } = parseEvidence(item, JSON.parse(readFileSync(join(folder, `${item}.json`), 'utf8')), words);
      if (!evidence) throw new Error(`${folder}: evidence ${refused}`);
      return evidence;
    });
    const measures = compareRuns(runs);
    for (const { name, medians, percent, steady } of measures) {
      // Rounding up means that a difference just over 10% never reads as 10%.
      const shown = Math.ceil(Number((percent * 100).toFixed(6))) / 100;
      console.log(`${steady ? 'steady  ' : 'UNSTEADY'} ${name.padEnd(18)}${medians.join(' / ')} ms, differ by ${shown}%`);
    }
    for (const { source, measurements } of runs) {
      const missed = requirementFailures(item, measurements);
      console.log(`${source} ${missed.length ? `missed: ${missed.join('; ')}` : 'met every target'}`);
    }
    const unsteady = measures.filter(({ steady }) => !steady);
    console.log(unsteady.length
      ? `Unsteady: ${unsteady.map(({ name }) => name).join(', ')} differ by more than ${allowedPercent}%, so the owner chooses another fixed machine`
      : `Steady: no medians differ by more than ${allowedPercent}%`);
    if (unsteady.length) process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 2;
  }
}
