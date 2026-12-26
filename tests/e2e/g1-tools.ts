import assert, { AssertionError } from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import type { withHarness } from './harness.ts';

type Harness = Parameters<Parameters<typeof withHarness>[1]>[0];

export function toolResult<T extends object>(result: unknown): T {
  if (result === null || typeof result !== 'object') {
    throw new AssertionError({
      actual: result, expected: 'a successful tool result',
      message: `Expected a successful tool result, received ${String(result)}`,
      stackStartFn: toolResult,
    });
  }
  return result as T;
}

export function expectToolError(result: unknown, code: string): string {
  assert.ok(typeof result === 'string', `Expected ${code}, received ${JSON.stringify(result)}`);
  assert.match(result, new RegExp(`^${code}: .+`));
  return result;
}

export async function createSpace(harness: Harness, agent: number, name: string, url: string) {
  const space = toolResult<{ spaceId: number; tabId: number; windowId: number }>(
    await harness.callTool(agent, 'spaces_create', { name, url }),
  );
  assert.ok(Number.isInteger(space.spaceId), 'Expected a Space id');
  assert.ok(Number.isInteger(space.tabId), 'Expected the first tab id');
  assert.ok(Number.isInteger(space.windowId), 'Expected the Space window id');
  return space;
}

export async function waitFor<T>(read: () => Promise<T>, matches: (value: T) => boolean, description: string, limitMs = 5_000) {
  const deadline = performance.now() + limitMs;
  let value = await read();
  while (!matches(value)) {
    if (performance.now() >= deadline) await (globalThis as any).dumpTrace?.();
    assert.ok(performance.now() < deadline, `${description}. Last observed value: ${JSON.stringify(value)}`);
    await delay(50);
    value = await read();
  }
  return value;
}
