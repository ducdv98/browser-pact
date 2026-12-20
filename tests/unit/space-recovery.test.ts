import assert from 'node:assert/strict';
import { test } from 'node:test';
// @ts-ignore The recovery decision is added by a later ticket.
import { decideRecovery } from '../../extension/src/background/recovery.ts';
import { maskUrl } from '../../shared/credential-mask.ts';
import { savedSpace } from './g3-fixtures.ts';

const epoch = 'browser-epoch';
const liveUrl = 'https://shop.example/cart?token=private';
const tab = { ...savedSpace().tabs[0], url: maskUrl(liveUrl) };
const saved = [{ ...savedSpace(), tabs: [tab] }];
const liveWindows = [{ id: 10, tabs: [{ id: 11, url: liveUrl }] }];

test('a worker restart reconciles the live window even when tabs have changed', () => {
  assert.deepEqual(decideRecovery({
    saved, liveWindows: [{ id: 10, tabs: [{ id: 14, url: 'about:blank' }] }],
    storedEpoch: epoch, currentEpoch: { epoch, canReconcile: true },
  }), [{ spaceId: 1, action: 'adopt' }]);
});

test('an extension reload validates every saved tab id and masked URL in the same window', () => {
  const decide = (windows: typeof liveWindows) => decideRecovery({
    saved, liveWindows: windows, storedEpoch: epoch, currentEpoch: { epoch, canReconcile: false },
  });
  assert.deepEqual(decide(liveWindows), [{ spaceId: 1, action: 'adopt' }]);
  for (const mismatch of [[], [{ id: 20, tabs: liveWindows[0].tabs }], [{ id: 10, tabs: [] }],
    [{ id: 10, tabs: [{ id: 12, url: liveUrl }] }],
    [{ id: 10, tabs: [{ id: 11, url: 'https://shop.example/other' }] }]]) {
    assert.deepEqual(decide(mismatch), [{ spaceId: 1, action: 'dormant' }]);
  }
});

test('a new epoch always leaves valid entries dormant, and malformed entries are dropped independently', () => {
  assert.deepEqual(decideRecovery({
    saved: [...saved, { ...saved[0], id: 2, windowId: null }, { ...saved[0], id: 3, tabs: null }],
    liveWindows, storedEpoch: epoch, currentEpoch: { epoch: 'new-browser-epoch', canReconcile: true },
  }), [{ spaceId: 1, action: 'dormant' }, { spaceId: 2, action: 'dormant' }, { spaceId: 3, action: 'drop' }]);
});
