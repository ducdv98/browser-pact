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
    ms: Number.isFinite(timings[file]) && timings[file] > 0 ? timings[file] : estimate,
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
