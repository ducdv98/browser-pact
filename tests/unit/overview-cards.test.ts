import assert from 'node:assert/strict';
import { test } from 'node:test';
// @ts-ignore The Overview card model is added by a later ticket.
import { cardModel, filterCounts, hostAndPath } from '../../extension/src/overview/cards.ts';
import type { SpaceSummary } from '../../shared/protocol.ts';
import { spaceSummary } from './g3-fixtures.ts';

const rows: [Partial<SpaceSummary>, string, string, string, string[]][] = [
  [{}, 'Agent driving', 'Checking the cart', 'Take over', ['Pause']],
  [{ control: 'AGENT_PAUSED' }, 'Paused', 'paused by you', 'Resume', []],
  [{ control: 'USER_CONTROL', userReason: 'handoff' }, 'Needs you', 'waiting for you', 'Open Space', ['Hand back to agent']],
  [{ control: 'USER_CONTROL', userReason: 'takeover' }, 'You have control', 'you took over · agent waiting', 'Hand back to agent', []],
  [{ control: 'USER_CONTROL', userReason: 'agent-disconnected', ownerConnected: false },
    'Agent left', 'agent disconnected', 'Open Space', []],
  [{ control: 'STOPPED' }, 'Stopped', 'stopped', 'Open Space', []],
  [{ control: 'STOPPED', error: 'Cart unavailable' }, 'Failed', 'Cart unavailable', 'Dismiss', []],
  [{ control: 'USER_CONTROL', userReason: 'unclaimed', owner: null }, 'Idle / No agent', 'Your cart', 'Open Space', []],
];

test('Overview cards use the state table for labels, last lines and actions', () => {
  for (const [changes, label, lastLine, primaryAction, secondaryActions] of rows) {
    const card = cardModel(spaceSummary(changes), 2_000);
    assert.deepEqual([card.label, card.lastLine, card.primaryAction, card.secondaryActions],
      [label, lastLine, primaryAction, secondaryActions], label);
    assert.equal(card.address, 'shop.example/cart');
  }
});

test('Overview counts hand-offs and failures under Needs you and takeovers under Paused', () => {
  const spaces = rows.map(([changes], index) => spaceSummary({ spaceId: index + 1, ...changes }));
  assert.deepEqual(filterCounts(spaces), { all: 8, needsYou: 2, paused: 2 });
  assert.deepEqual(filterCounts([]), { all: 0, needsYou: 0, paused: 0 });
});

test('Overview addresses expose only the host and path of a web URL', () => {
  assert.equal(hostAndPath('https://person:pass@shop.example:8443/orders/42?token=hide#private'),
    'shop.example:8443/orders/42');
  assert.equal(hostAndPath('http://shop.example/'), 'shop.example/');
});
