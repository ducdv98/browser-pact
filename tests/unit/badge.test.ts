import assert from 'node:assert/strict';
import { test } from 'node:test';
import { badgeFor, toolbarBadge } from '../../extension/src/background/badge.ts';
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

test('the toolbar badge follows recording and Space changes', (t) => {
  let text: string | undefined;
  let color: chrome.action.BadgeColorDetails['color'] | undefined;
  const originalChrome = globalThis.chrome;
  t.after(() => { globalThis.chrome = originalChrome; });
  globalThis.chrome = {
    action: {
      setBadgeText: async (details) => { text = details.text; },
      setBadgeBackgroundColor: async (details) => { color = details.color; },
    },
  } as typeof chrome;
  const spaces = [spaceSummary()];
  const badge = toolbarBadge(() => spaces);
  badge.changed();
  assert.equal(text, '1');
  badge.setRecording(true);
  assert.deepEqual([text, color], ['REC', '#dc2626']);
  spaces.push(spaceSummary({ spaceId: 2, control: 'USER_CONTROL', userReason: 'handoff' }));
  badge.changed();
  assert.deepEqual([text, color], ['!', '#d97706']);
  spaces.pop();
  badge.changed();
  assert.equal(text, 'REC');
  badge.setRecording(false);
  assert.equal(text, '1');
  spaces.pop();
  badge.changed();
  assert.equal(text, '');
});
