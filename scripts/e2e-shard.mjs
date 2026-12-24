/**
 * How many times as long as the average file these take. Only for files that the nightly run on main has not measured yet.
 * @type {Readonly<Record<string, number>>}
 */
const LONG_FILES = {
  'tests/e2e/dock-click.test.ts': 18,
  'tests/e2e/pause.test.ts': 12,
  'tests/e2e/demo-video.test.ts': 4,
  'tests/e2e/agent-benchmark.test.ts': 3,
};

/**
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
  const measured = sorted.map((file) => timings[file]).filter((ms) => Number.isFinite(ms) && ms > 0);
  if (measured.length === 0) {
    sorted.forEach((file, index) => shards[index % count].push(file));
    return shards;
  }

  const estimate = measured.reduce((sum, ms) => sum + ms, 0) / measured.length;
  const weights = sorted.map((file) => ({
    file,
    ms: Number.isFinite(timings[file]) && timings[file] > 0 ? timings[file] : estimate * (LONG_FILES[file] ?? 1),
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
