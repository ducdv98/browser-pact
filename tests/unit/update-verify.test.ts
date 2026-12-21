import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fakeSigner, fakeVerifier, policy, releaseArchive } from './g5-fixtures.ts';
import type { SignedEvidence } from './g5-fixtures.ts';

type Verify = (options: {
  tarball: Buffer; bundle: Buffer; tag: string; policy: typeof policy;
  verifyBundle(bundle: Buffer): Promise<SignedEvidence>;
}) => Promise<{ manifest: { version: string } }>;

const verificationModule = '../../broker/update-verify.ts';
const verifyScript = '../../scripts/verify-release.ts';
const loadVerifier = async (): Promise<{ verifyRelease: Verify }> => import(verificationModule);
const tag = 'v0.0.2';

function releaseInput(tarball = releaseArchive()) {
  return { tarball, bundle: fakeSigner(tarball, tag).bytes, tag, policy, verifyBundle: fakeVerifier };
}

test('the release verifier and verification script accept the same valid release', async () => {
  const { verifyRelease } = await loadVerifier();
  const script: { verifyRelease: Verify } = await import(verifyScript);
  const input = releaseInput();
  assert.equal((await verifyRelease(input)).manifest.version, '0.0.2');
  assert.equal((await script.verifyRelease(input)).manifest.version, '0.0.2');
});

for (const field of ['san', 'issuer', 'repositoryUrl', 'ref', 'repositoryId', 'ownerId', 'runnerEnvironment']) {
  test(`rejects verified evidence with a different ${field}`, async () => {
    const { verifyRelease } = await loadVerifier();
    const input = releaseInput();
    const evidence = await fakeVerifier(input.bundle);
    evidence.certificate[field] += '-different';
    await assert.rejects(verifyRelease({ ...input, bundle: Buffer.from(JSON.stringify(evidence)) }));
  });
}

test('rejects an otherwise valid release when the signature verifier fails', async () => {
  const { verifyRelease } = await loadVerifier();
  await assert.rejects(verifyRelease({
    ...releaseInput(),
    async verifyBundle() { throw new Error('fixture certificate verification failed'); },
  }), /fixture certificate verification failed/);
});

test('rejects a substituted tarball and a statement with the wrong subject or predicate', async () => {
  const { verifyRelease } = await loadVerifier();
  const script: { verifyRelease: Verify } = await import(verifyScript);
  const input = releaseInput();
  const changed = { ...input, tarball: releaseArchive('0.0.3') };
  await assert.rejects(verifyRelease(changed));
  await assert.rejects(script.verifyRelease(changed));
  const wrongName = await fakeVerifier(input.bundle);
  wrongName.statement.subject[0].name = 'other.tar.gz';
  await assert.rejects(verifyRelease({ ...input, bundle: Buffer.from(JSON.stringify(wrongName)) }));
  const wrongPredicate = await fakeVerifier(input.bundle);
  wrongPredicate.statement.predicateType = 'https://slsa.dev/provenance/v0.2';
  await assert.rejects(verifyRelease({ ...input, bundle: Buffer.from(JSON.stringify(wrongPredicate)) }));
});

test('rejects a signed archive with a mismatched manifest hash or tag version', async () => {
  const { verifyRelease } = await loadVerifier();
  for (const changes of [{ badHash: true }, { manifestVersion: '0.0.3' }]) {
    await assert.rejects(verifyRelease(releaseInput(releaseArchive('0.0.2', changes))));
  }
});
