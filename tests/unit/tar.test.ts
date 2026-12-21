import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tarFixture } from './g5-fixtures.ts';
import type { TarFixtureEntry } from './g5-fixtures.ts';

const tarModule = '../../shared/tar.ts';
const loadTar = async (): Promise<{
  readTar(gzip: Buffer): Promise<readonly { path: string; type: 'file' | 'directory'; bytes?: Buffer }[]>;
}> => import(tarModule);

test('reads relative files and directories with their exact contents', async () => {
  const { readTar } = await loadTar();
  const entries = await readTar(tarFixture([
    { path: 'extension/', type: '5' },
    { path: 'extension/manifest.json', bytes: Buffer.from('{"name":"browser-pact"}') },
    { path: 'broker.mjs', bytes: Buffer.from([0, 1, 255]) },
  ]));
  assert.deepEqual(entries.map(({ path, type }) => [path.replace(/\/$/, ''), type]), [
    ['extension', 'directory'], ['extension/manifest.json', 'file'], ['broker.mjs', 'file'],
  ]);
  assert.deepEqual(entries.find(({ path }) => path === 'broker.mjs')?.bytes, Buffer.from([0, 1, 255]));
});

const invalid: [string, TarFixtureEntry][] = [
  ['absolute paths', { path: '/outside.txt' }],
  ['parent references', { path: 'extension/../outside.txt' }],
  ['symbolic links', { path: 'alias.txt', type: '2', link: 'inside.txt' }],
  ['hard links', { path: 'alias.txt', type: '1', link: 'inside.txt' }],
  ['character devices', { path: 'device', type: '3' }],
  ['block devices', { path: 'device', type: '4' }],
  ['FIFOs', { path: 'fifo', type: '6' }],
];
for (const [name, entry] of invalid) {
  test(`rejects archives containing ${name}`, async () => {
    const { readTar } = await loadTar();
    await assert.rejects(readTar(tarFixture([{ path: 'inside.txt' }, entry])));
  });
}

test('rejects an archive larger than 32 MiB after decompression', async () => {
  const { readTar } = await loadTar();
  const gzip = tarFixture([
    { path: 'one', bytes: Buffer.alloc(16 * 1024 * 1024) },
    { path: 'two', bytes: Buffer.alloc(16 * 1024 * 1024 + 1) },
  ]);
  assert.ok(gzip.length < 8 * 1024 * 1024);
  await assert.rejects(readTar(gzip), /size|limit|large/i);
});

test('rejects truncated gzip data', async () => {
  const { readTar } = await loadTar();
  await assert.rejects(readTar(tarFixture([{ path: 'broker.mjs' }]).subarray(0, 24)));
});
