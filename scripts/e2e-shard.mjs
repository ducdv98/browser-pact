import { basename } from 'node:path';

/** What a file takes in ms when no file has been measured. Otherwise the average of the measured ones stands for it. */
const TYPICAL_MS = 8_000;

/**
 * What the long files take in seconds on hosted Linux. The nightly run on main measures each file, but it can miss a new
 * one, and a file can have grown since. The longer of the two figures counts.
 * @type {Readonly<Record<string, number>>}
 */
const LONG_FILES = {
  pause: 195,
  results: 130,
  'dock-click': 100,
  'dock-click-pointer': 100,
  'dock-mouse': 85,
  'take-over': 80,
  'demo-video': 60,
  'input-deadline': 55,
  'agent-benchmark': 52,
  'human-input-race': 40,
  'isolated-profile': 35,
  iframes: 30,
  'person-focus': 25,
  'record-first-frame': 25,
  'claude-session': 20,
  'kept-page': 20,
  'navigate-input': 20,
  'written-page': 18,
};

/**
 * Gives each file to the shard with the least to do so far, the longest first.
 * @param {readonly string[]} files
 * @param {number} count
 * @param {Readonly<Record<string, number>>} [timings]
 */
export function shardFiles(files, count, timings = {}) {
  if (!Number.isSafeInteger(count) || count < 1) {
    throw new RangeError('Shard count must be a positive integer');
  }
  /** @type {string[][]} */
  const shards = Array.from({ length: count }, () => []);
  const sorted = [...files].sort();
  const measuredMs = (/** @type {string} */ file) => (Number.isFinite(timings[file]) && timings[file] > 0 ? timings[file] : 0);
  const measured = sorted.map(measuredMs).filter(Boolean);
  const estimate = measured.length ? measured.reduce((sum, ms) => sum + ms, 0) / measured.length : TYPICAL_MS;
  const weights = sorted.map((file) => ({
    file, ms: Math.max(measuredMs(file), (LONG_FILES[basename(file, '.test.ts')] ?? 0) * 1_000) || estimate,
  }));
  weights.sort((left, right) => right.ms - left.ms);
  const totals = shards.map(() => 0);
  for (const { file, ms } of weights) {
    const lightest = totals.indexOf(Math.min(...totals));
    shards[lightest].push(file);
    totals[lightest] += ms;
  }
  return shards.map((shard) => shard.sort());
}
