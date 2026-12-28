import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { SpaceSummary } from '../../shared/protocol.ts';
import { controlSite } from './control-fixture.ts';
import { firefoxHarness } from './harness.ts';
import { firefoxPerson } from './person.ts';

/** One Agent with a Space on the control page, its Shield up, and the Person at the keyboard. */
export async function setup(t: TestContext, options?: Parameters<typeof firefoxHarness>[1]) {
  const site = await controlSite(t);
  const harness = await firefoxHarness(t, options);
  const agent = await harness.agent('Claude Code');
  async function call<T = any>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const reply = await agent.call(name, args);
    assert.equal(reply.isError, false, `${name}: ${reply.text}`);
    return (reply.text.startsWith('{') ? JSON.parse(reply.text) : reply.text) as T;
  }
  const space = await call<SpaceSummary & { tabId: number }>('spaces_create', { name: 'Shield', url: site.url });
  await site.loaded();
  await site.shield('up');
  return { site, harness, agent, call, space, person: firefoxPerson(t) };
}

export type Setup = Awaited<ReturnType<typeof setup>>;
