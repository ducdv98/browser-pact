import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { now, releaseDirectory } from './g5-fixtures.ts';

const prepareModule = '../../extension/src/background/update-prepare.ts';

async function fixture(t: TestContext) {
  const { createUpdatePreparation }: {
    createUpdatePreparation(options: {
      now: () => number; isIdle: () => boolean; saveCheckpoint: () => Promise<void>;
    }): {
      idle(): boolean;
      prepare(): Promise<boolean>;
      canAssignSpace(): boolean;
      unreserve(): void;
      reload(): boolean;
    };
  } = await import(prepareModule);
  let clock = now;
  const state = { held: false, inFlight: false, checkpointFails: false };
  const checkpoint = join(releaseDirectory(t), 'checkpoint.json');
  const preparation = createUpdatePreparation({
    now: () => clock,
    isIdle: () => !state.held && !state.inFlight,
    async saveCheckpoint() {
      if (state.checkpointFails) throw new Error('fixture checkpoint failure');
      writeFileSync(checkpoint, JSON.stringify({ savedAt: clock }));
    },
  });
  return { preparation, state, checkpoint, advance(ms: number) { clock += ms; } };
}

test('reports idle only when no Space is held and no command is in flight', async (t) => {
  const { preparation, state } = await fixture(t);
  assert.equal(preparation.idle(), true);
  state.held = true;
  assert.equal(preparation.idle(), false);
  assert.equal(await preparation.prepare(), false);
  state.held = false;
  state.inFlight = true;
  assert.equal(preparation.idle(), false);
  assert.equal(await preparation.prepare(), false);
  assert.equal(preparation.canAssignSpace(), true);
});

test('prepare saves a fresh checkpoint and reserves Space admission for 30 seconds', async (t) => {
  const { preparation, checkpoint, advance } = await fixture(t);
  writeFileSync(checkpoint, JSON.stringify({ savedAt: now - 1 }));
  assert.equal(await preparation.prepare(), true);
  assert.deepEqual(JSON.parse(readFileSync(checkpoint, 'utf8')), { savedAt: now });
  assert.equal(preparation.canAssignSpace(), false);
  advance(29_999);
  assert.equal(preparation.canAssignSpace(), false);
  advance(1);
  assert.equal(preparation.canAssignSpace(), true);
});

test('a failed checkpoint leaves Space admission open and unreserve releases an accepted prepare', async (t) => {
  const { preparation, state } = await fixture(t);
  state.checkpointFails = true;
  assert.equal(await preparation.prepare(), false);
  assert.equal(preparation.canAssignSpace(), true);
  state.checkpointFails = false;
  assert.equal(await preparation.prepare(), true);
  assert.equal(preparation.canAssignSpace(), false);
  preparation.unreserve();
  assert.equal(preparation.canAssignSpace(), true);
});

test('reload rechecks for held Spaces and commands and requires a current reservation', async (t) => {
  const { preparation, state, advance } = await fixture(t);
  assert.equal(await preparation.prepare(), true);
  state.held = true;
  assert.equal(preparation.reload(), false);
  state.held = false;
  state.inFlight = true;
  assert.equal(preparation.reload(), false);
  state.inFlight = false;
  assert.equal(await preparation.prepare(), true);
  advance(30_001);
  assert.equal(preparation.reload(), false);
  assert.equal(await preparation.prepare(), true);
  assert.equal(preparation.reload(), true);
});
