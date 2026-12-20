import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  EXTENSION_ID,
  EXTENSION_PUBLIC_KEY,
  resolveStateFolder,
} from '../../shared/identity.ts';

test('the extension public key pins the recorded Chrome extension ID', () => {
  const key = Buffer.from(EXTENSION_PUBLIC_KEY, 'base64');
  const hashPrefix = createHash('sha256').update(key).digest('hex').slice(0, 32);
  const extensionId = Array.from(hashPrefix, (digit) =>
    'abcdefghijklmnop'.charAt(Number.parseInt(digit, 16)),
  ).join('');

  assert.equal(EXTENSION_ID, extensionId);
});

test('the state folder defaults to .browser-pact in the home directory', () => {
  const homeDirectory = homedir();

  assert.equal(resolveStateFolder(homeDirectory, {}), join(homeDirectory, '.browser-pact'));
});

test('BROWSER_PACT_HOME overrides the default state folder', () => {
  const override = '/tmp/browser-pact-test-state';

  assert.equal(resolveStateFolder(homedir(), { BROWSER_PACT_HOME: override }), override);
});
