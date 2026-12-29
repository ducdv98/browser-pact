import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLeases } from '../../firefox/holder-leases.ts';
import { eventLine } from '../../firefox/holder-wire.ts';

function fixture() {
  const commands: [string, any][] = [];
  const leases = createLeases(async (method, params) => { commands.push([method, params]); });
  return { leases, commands };
}
const intercept = (leases: ReturnType<typeof createLeases>, id: string) =>
  leases.remember('network.addIntercept', {}, { intercept: id });

test('a release undoes each change that is still in force, and lets what an intercept has paused go', async () => {
  const { leases, commands } = fixture();
  intercept(leases, 'first');
  leases.remember('browsingContext.setViewport', { context: 'tab', viewport: { width: 1, height: 1 } }, {});
  leases.remember('emulation.setNetworkConditions', { contexts: ['tab'], networkConditions: { type: 'offline' } }, {});
  leases.remember('emulation.setUserAgentOverride', { contexts: ['tab'], userAgent: 'UA' }, {});
  leases.remember('emulation.setUserAgentOverride', { contexts: ['tab'], userAgent: null }, {});
  for (const request of ['waiting', 'answered']) {
    leases.event('network.beforeRequestSent', { isBlocked: true, intercepts: ['first'], request: { request } });
  }
  leases.sent('network.continueRequest', { request: 'answered' });
  await leases.release();
  assert.deepEqual(commands, [
    ['emulation.setNetworkConditions', { contexts: ['tab'], networkConditions: null }],
    ['browsingContext.setViewport', { context: 'tab', viewport: null, devicePixelRatio: null }],
    ['network.removeIntercept', { intercept: 'first' }],
    ['network.continueRequest', { request: 'waiting' }],
  ]);
  commands.length = 0;
  await leases.release();
  assert.deepEqual(commands, []);
});

test('a change that Firefox takes after its Broker has gone is undone alone', async () => {
  const { leases, commands } = fixture();
  await leases.release();
  intercept(leases, 'of-the-next-broker');
  const late = intercept(leases, 'late');
  await leases.undo(late);
  assert.deepEqual(commands, [['network.removeIntercept', { intercept: 'late' }]]);
});

test('a paused request too large for the Broker is still answered', () => {
  const event = (url: string, headers: unknown[], isBlocked = true) =>
    ['network.beforeRequestSent', { isBlocked, request: { request: 'large', url, headers } }] as const;
  const big = 'x'.repeat(5_000_000);
  // Its rules need only the URL.
  const trimmed = eventLine(...event('https://page.test/', [{ name: 'a', value: { type: 'string', value: big } }]));
  assert.deepEqual(JSON.parse(trimmed.line!).params.request, { request: 'large', url: 'https://page.test/', headers: [] });
  assert.deepEqual(eventLine(...event(`https://page.test/?${big}`, [])), { fail: 'large' });
  assert.deepEqual(eventLine(...event(`https://page.test/?${big}`, [], false)), {});
});
