import assert from 'node:assert/strict';
import { test } from 'node:test';
import { firefoxHarness } from './harness.ts';

test('invalid Firefox navigation arguments are rejected before startup', { timeout: 20_000 }, async (t) => {
  const harness = await firefoxHarness(t, { brokenStart: true });
  const agent = await harness.agent('Invalid navigation');
  for (const args of [
    { tabId: 1 },
    { tabId: 1, url: harness.url('/page'), reload: true },
    { tabId: 1, url: 'file:///tmp/page' },
    { tabId: 1, reload: true, timeoutMs: -1 },
  ]) {
    const reply = await agent.call('browser_navigate', args);
    assert.equal(reply.isError, true);
    assert.match(reply.text, /^BAD_REQUEST:/);
  }
  const protectedPage = await agent.call('browser_navigate', { tabId: 1, url: 'about:config' });
  assert.equal(protectedPage.isError, true);
  assert.match(protectedPage.text, /^PROTECTED_PAGE:/);
});

test('a commit wait ends with its own navigation after one that was only started', { timeout: 40_000 }, async (t) => {
  const harness = await firefoxHarness(t);
  const agent = await harness.agent('Back to back');
  const call = async (name: string, args: Record<string, unknown>) => {
    const reply = await agent.call(name, args);
    assert.equal(reply.isError, false, reply.text);
    return JSON.parse(reply.text);
  };
  const { tabId } = await call('spaces_create', { name: 'Back to back', url: harness.url('/start') });
  await call('browser_navigate', { tabId, url: harness.url('/first'), waitUntil: 'none' });
  const next = await call('browser_navigate', { tabId, url: harness.url('/slow'), waitUntil: 'commit' });
  assert.equal(next.url, harness.url('/slow'));
  assert.equal(next.title, 'slow');
});
