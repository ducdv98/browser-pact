import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { verifyBundleWithTrustRoot } from '../../broker/update-verify.ts';

// A real provenance bundle signed in GitHub Actions. Verification uses the pinned trust roots
// and the bundle's own timestamp, so it holds no matter when the test runs.
const bundle = readFileSync(fileURLToPath(new URL('../fixtures/provenance-bundle.json', import.meta.url)));

test('verifies a real signed bundle against the pinned trust roots and reads its identity', async () => {
  const { certificate, statement } = await verifyBundleWithTrustRoot(bundle);
  assert.equal(certificate.issuer, 'https://token.actions.githubusercontent.com');
  assert.equal(certificate.runnerEnvironment, 'github-hosted');
  assert.match(certificate.san, /^https:\/\/github\.com\/[^/]+\/[^/]+\/\.github\/workflows\/[^@]+@refs\//);
  assert.match(certificate.repositoryId, /^\d+$/);
  assert.match(certificate.ownerId, /^\d+$/);
  assert.equal(statement.predicateType, 'https://slsa.dev/provenance/v1');
});

test('refuses a bundle whose signed statement was altered', async () => {
  const altered = JSON.parse(bundle.toString());
  const payload = Buffer.from(altered.dsseEnvelope.payload, 'base64');
  payload[payload.length - 3] ^= 1;
  altered.dsseEnvelope.payload = payload.toString('base64');
  await assert.rejects(verifyBundleWithTrustRoot(Buffer.from(JSON.stringify(altered))));
});
