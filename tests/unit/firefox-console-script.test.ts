import assert from 'node:assert/strict';
import { test } from 'node:test';
import { consoleScript } from '../../mcp/firefox/console-script.ts';

async function run(code: string) {
  const source = consoleScript(code, true);
  assert.equal(typeof source, 'string', JSON.stringify(source));
  return (await new Function(`return (${source})`)()()).value;
}

for (const [code, value] of [
  ['const r = await Promise.resolve({ id: 7 });\n(await r).id', 7],
  ['const r = await Promise.resolve({ id: 7 }); (await r).id', 7],
  ['const a = await 1;\n[a, a]', [1, 1]],
  ['const a = await 1;\n`${a}!`', '1!'],
  ['const a = await 1;\n-a', -1],
  // Without a ";" such a line goes on from the one before, also when a comment there ends in one.
  ['const f = await Promise.resolve((x) => x + 1)\nf\n(2)', 3],
  ['const f = await Promise.resolve((x) => x + 1)\nf // twice;\n(2)', 3],
] as const) {
  test(`statements with await give the last value: ${JSON.stringify(code)}`, async () => {
    assert.deepEqual(await run(code), value);
  });
}
