function quantile(sorted: readonly number[], fraction: number) {
  const position = (sorted.length - 1) * fraction;
  const below = sorted[Math.floor(position)];
  return below + (sorted[Math.ceil(position)] - below) * (position % 1);
}

/** Rounding up means that a figure just over its limit never reads as being at it. */
const roundUp = (ms: number) => Math.ceil(Number((ms * 1000).toFixed(6))) / 1000;

/**
 * Median, spread and count of the samples in ms after the warm-up.
 * The spread is the interquartile range: the width of the middle half of the samples.
 */
export function summarize(samples: readonly number[], warmUp: number) {
  const sorted = samples.slice(warmUp).sort((left, right) => left - right);
  if (!sorted.length) throw new RangeError('No sample is left after the warm-up');
  return {
    median: roundUp(quantile(sorted, 0.5)),
    spread: roundUp(quantile(sorted, 0.75) - quantile(sorted, 0.25)),
    samples: sorted.length,
  };
}
