import assert from 'node:assert/strict';
import { link, mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { readEvaluationFile } from '../../mcp/evaluation-file.ts';
import { temporaryHome } from './broker-wire.ts';

test('evaluation files refuse protected paths, symlink aliases and hard-link aliases', async (t) => {
  const { home } = temporaryHome(t);
  const state = join(home, 'state');
  const reports = join(state, 'reports');
  const protectedPath = join(state, 'private.js');
  const report = join(reports, 'example.js');
  const symbolic = join(home, 'symbolic.js');
  const hard = join(home, 'hard.js');
  await mkdir(reports, { recursive: true });
  await writeFile(protectedPath, 'protected');
  await writeFile(report, 'public');
  await symlink(protectedPath, symbolic);
  await link(protectedPath, hard);
  const prior = process.env.BROWSER_PACT_HOME;
  process.env.BROWSER_PACT_HOME = state;
  t.after(() => {
    if (prior === undefined) delete process.env.BROWSER_PACT_HOME;
    else process.env.BROWSER_PACT_HOME = prior;
  });

  assert.equal(await readEvaluationFile(report), 'public');
  await assert.rejects(readEvaluationFile(protectedPath), { code: 'BAD_REQUEST' });
  await assert.rejects(readEvaluationFile(symbolic), { code: 'BAD_REQUEST' });
  await assert.rejects(readEvaluationFile(hard), { code: 'BAD_REQUEST' });
});
