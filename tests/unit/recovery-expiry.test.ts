import assert from 'node:assert/strict';
import { test } from 'node:test';
// @ts-ignore Dormant expiry is added by a later ticket.
import { expireDormant } from '../../extension/src/background/dormant.ts';
import { savedSpace } from './g3-fixtures.ts';

test('only Saved Spaces dormant for at least seven days expire', () => {
  const week = 7 * 24 * 60 * 60 * 1_000;
  const now = 2 * week;
  const live = savedSpace();
  const recent = { ...live, id: 2, windowId: null, dormantSince: now - week + 1 };
  const atDeadline = { ...recent, id: 3, dormantSince: now - week };
  const pastDeadline = { ...recent, id: 4, dormantSince: now - week - 1 };
  assert.deepEqual(expireDormant([live, recent, atDeadline, pastDeadline], now), [live, recent]);
});
