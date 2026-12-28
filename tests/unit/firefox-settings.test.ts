import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { firefoxSelected } from '../../mcp/firefox/driver.ts';
import { temporaryHome } from './broker-wire.ts';

test('only missing or valid settings can select a browser', async (t) => {
  const { home } = temporaryHome(t);
  const settings = join(home, 'settings.json');
  assert.equal(firefoxSelected(home), false);
  await mkdir(settings);
  assert.throws(() => firefoxSelected(home), /Could not read.*settings\.json/);
});

test('malformed settings report the file instead of selecting Chrome', async (t) => {
  const { home } = temporaryHome(t);
  const settings = join(home, 'settings.json');
  for (const contents of ['{', 'null', '[]']) {
    await writeFile(settings, contents);
    assert.throws(() => firefoxSelected(home), /Invalid.*settings\.json/);
  }
  await writeFile(settings, '{}');
  assert.equal(firefoxSelected(home), false);
  await writeFile(settings, '{"browser":"firefox"}');
  assert.equal(firefoxSelected(home), true);
});
