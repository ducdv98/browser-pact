import assert from 'node:assert/strict';
import { test } from 'node:test';
// @ts-ignore Reclaim rules are added by a later ticket.
import { assignReclaim, mayReclaim, reclaimForSave } from '../../shared/reclaim.ts';
import { noReclaim, reclaim, spaceSummary } from './g3-fixtures.ts';

test('reclaim requires both the original key and proof', () => {
  assert.equal(mayReclaim(reclaim, 'agent-a', 'proof-a'), true);
  assert.equal(mayReclaim(reclaim, 'agent-a', 'different-proof'), false);
  assert.equal(mayReclaim(reclaim, 'agent-b', 'proof-a'), false);
  assert.equal(mayReclaim(reclaim, 'agent-a', undefined), false);
  assert.equal(mayReclaim(noReclaim, null, null), false);
});

test('checkpoint reclaim survives driving and hand-off, and clears when the Person holds the Space', () => {
  for (const state of [spaceSummary(), spaceSummary({ control: 'USER_CONTROL', userReason: 'handoff' })]) {
    assert.deepEqual(reclaimForSave({ ...state, ownerProof: 'proof-a' }), reclaim);
    assert.deepEqual(reclaimForSave({ ...state, ownerProof: undefined }), noReclaim);
  }
  for (const state of [
    spaceSummary({ control: 'USER_CONTROL', userReason: 'takeover' }),
    spaceSummary({ control: 'AGENT_PAUSED' }),
    spaceSummary({ control: 'STOPPED', owner: null }),
  ]) {
    assert.deepEqual(reclaimForSave({ ...state, ownerProof: 'proof-a', reclaim }), noReclaim);
  }
});

test('Assign installs only the selected connection’s reclaim record and requires a proof', () => {
  const assigned = assignReclaim(reclaim, { agentKey: 'agent-b', reconnectProof: 'proof-b' });
  assert.deepEqual(assigned, { agentKey: 'agent-b', proof: 'proof-b' });
  assert.equal(mayReclaim(assigned, 'agent-a', 'proof-a'), false);
  assert.equal(mayReclaim(assigned, 'agent-b', 'proof-b'), true);
  assert.throws(() => assignReclaim(reclaim, { agentKey: 'agent-b' }), {
    code: 'UNAUTHORIZED', message: 'The native host must be updated before assigning a restored Space.',
  });
  assert.deepEqual(reclaim, { agentKey: 'agent-a', proof: 'proof-a' });
});
