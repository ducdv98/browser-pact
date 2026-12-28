import assert from 'node:assert/strict';
import { test } from 'node:test';
import { executeFirefoxStep } from '../../broker/firefox-commands.ts';

type Command = Parameters<typeof executeFirefoxStep>[0];

test('a navigation that does not wait for the load does not wait for an answer that may never come', { timeout: 5_000 }, async () => {
  const silent = (() => new Promise(() => {})) as Command;
  await executeFirefoxStep(silent, { kind: 'navigate', context: 'tab', url: 'https://example.test/', wait: 'none' });

  const refused = (async () => { throw new Error('refused'); }) as Command;
  await assert.rejects(executeFirefoxStep(refused, {
    kind: 'navigate', context: 'tab', url: 'https://example.test/', wait: 'none',
  }), /refused/);
});
