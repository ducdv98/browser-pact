import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shardFiles } from '../../scripts/e2e-shard.mjs';

test('distributes files evenly by count when no durations are available', () => {
  const files = ['e', 'b', 'd', 'c', 'a'];
  assert.deepEqual(shardFiles(files, 3), [['a', 'd'], ['b', 'e'], ['c']]);
  assert.deepEqual(shardFiles(['a'], 3), [['a'], [], []]);
});

test('balances measured durations across shards and estimates new files', () => {
  const files = ['e', 'b', 'd', 'c', 'a'];
  const durations = { a: 10, b: 9, c: 5, d: 4, obsolete: 100 };
  assert.deepEqual(shardFiles(files, 2, durations), [['a', 'c', 'd'], ['b', 'e']]);
});

test('keeps files that are known to be long apart until they have been measured', () => {
  const short = ['a', 'b', 'c', 'd', 'm'].map((name) => `tests/e2e/${name}.test.ts`);
  const long = ['dock-click', 'pause'].map((name) => `tests/e2e/${name}.test.ts`);
  const durations = Object.fromEntries(short.map((file) => [file, 10]));
  const shards = shardFiles([...short, ...long], 2, durations);
  assert.equal(shards.filter((shard) => shard.some((file) => long.includes(file))).length, 2);
});
