import assert from 'node:assert/strict';
import { test } from 'node:test';
// @ts-ignore The badge model is added by a later ticket.
import { badgeFor } from '../../extension/src/background/badge.ts';
import { spaceSummary } from './g3-fixtures.ts';

test('Needs you takes precedence over recording and the driving count', () => {
  const driving = spaceSummary();
  const handoff = spaceSummary({ spaceId: 2, control: 'USER_CONTROL', userReason: 'handoff' });
  const failure = spaceSummary({ spaceId: 3, control: 'STOPPED', error: 'Cart unavailable' });
  assert.deepEqual(badgeFor([driving, handoff], true), { text: '!', color: 'amber' });
  assert.deepEqual(badgeFor([driving, failure], true), { text: '!', color: 'amber' });
  assert.deepEqual(badgeFor([driving], true), { text: 'REC', color: 'red' });
});

test('the badge counts only driving Spaces and is empty when none are driving', () => {
  const paused = spaceSummary({ control: 'AGENT_PAUSED' });
  const takeover = spaceSummary({ spaceId: 4, control: 'USER_CONTROL', userReason: 'takeover' });
  assert.equal(badgeFor([paused, takeover, spaceSummary({ spaceId: 2 }), spaceSummary({ spaceId: 3 })], false).text, '2');
  assert.equal(badgeFor([paused, takeover], false).text, '');
  assert.equal(badgeFor([], false).text, '');
});
