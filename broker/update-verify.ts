import { createHash } from 'node:crypto';
import { bundleFromJSON } from '@sigstore/bundle';
import { TrustedRoot } from '@sigstore/protobuf-specs';
import { toSignedEntity, toTrustMaterial, Verifier } from '@sigstore/verify';
import githubRootJson from './trusted-root-github.json' with { type: 'json' };
import trustedRootJson from './trusted-root.json' with { type: 'json' };
import { PRODUCT_NAME } from '../shared/identity.ts';
import { readTar } from '../shared/tar.ts';

export interface ReleasePolicy {
  repository: string;
  repositoryId: string;
  ownerId: string;
}

// The one place the trusted repository is named. The numeric ids make a deleted and re-created
// repository, or a look-alike, fail to match.
export const releasePolicy: ReleasePolicy = {
  repository: 'ducdv98/browser-pact',
  repositoryId: '1504253180',
  ownerId: '28728373',
};

export const WORKFLOW_FILE = '.github/workflows/release.yml';
export const OIDC_ISSUER = 'https://token.actions.githubusercontent.com';

export interface SignedEvidence {
  certificate: Record<string, string>;
  statement: {
    _type: string;
    predicateType: string;
    subject: { name: string; digest: { sha256: string } }[];
  };
}

const FULCIO = '1.3.6.1.4.1.57264.1.';
// Fulcio identity fields are DER UTF8Strings (tag 0x0c, then the length).
function derString(bytes: Buffer) {
  if (bytes[0] !== 0x0c) return bytes.toString('utf8');
  const first = bytes[1];
  const lengthBytes = first < 0x80 ? 0 : first & 0x7f;
  const length = lengthBytes === 0 ? first : bytes.readUIntBE(2, lengthBytes);
  const start = 2 + lengthBytes;
  if (start + length !== bytes.length) throw new Error('Malformed certificate identity field.');
  return bytes.toString('utf8', start, start + length);
}

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

// Two pinned trust roots: the Sigstore public-good instance (timestamp from the transparency log,
// embedded SCT) and GitHub's own instance, which signs attestations with a timestamp authority.
const instances = [
  { root: trustedRootJson, options: { tlogThreshold: 1, ctlogThreshold: 1, timestampThreshold: 1 } },
  { root: githubRootJson, options: { tlogThreshold: 0, ctlogThreshold: 0, timestampThreshold: 1 } },
];

// Verifies signature, certificate chain and timestamp against a pinned trust root, then reads the
// signed identity out of the certificate.
export async function verifyBundleWithTrustRoot(bundleBytes: Buffer): Promise<SignedEvidence> {
  const bundle = bundleFromJSON(JSON.parse(bundleBytes.toString('utf8')));
  const entity = toSignedEntity(bundle);
  let signer: ReturnType<Verifier['verify']> | undefined;
  const failures: string[] = [];
  for (const { root, options } of instances) {
    try {
      signer = new Verifier(toTrustMaterial(TrustedRoot.fromJSON(root)), options).verify(entity);
      break;
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
    }
  }
  if (!signer) throw new Error(`The bundle did not verify against a pinned trust root: ${failures.join('; ')}`);
  if (entity.key.$case !== 'certificate') throw new Error('The bundle has no signing certificate.');
  const certificate = entity.key.certificate;
  const extension = (suffix: number) => {
    const raw = certificate.extension(`${FULCIO}${suffix}`)?.valueObj.value;
    if (raw === undefined) throw new Error(`The certificate lacks identity field ${suffix}.`);
    return derString(raw);
  };
  if (bundle.content.$case !== 'dsseEnvelope') throw new Error('The bundle holds no provenance statement.');
  const { payloadType, payload } = bundle.content.dsseEnvelope;
  if (payloadType !== 'application/vnd.in-toto+json') throw new Error('Unexpected statement type.');
  return {
    certificate: {
      san: signer.identity?.subjectAlternativeName ?? '',
      issuer: extension(8),
      repositoryUrl: extension(12),
      ref: extension(14),
      repositoryId: extension(15),
      ownerId: extension(17),
      runnerEnvironment: extension(11),
    },
    statement: JSON.parse(Buffer.from(payload).toString('utf8')),
  };
}

export interface VerifyOptions {
  tarball: Buffer;
  bundle: Buffer;
  tag: string;
  policy?: ReleasePolicy;
  verifyBundle?: (bundle: Buffer) => Promise<SignedEvidence>;
}

export interface ReleaseManifest {
  name: string;
  version: string;
  protocol: { min: number; max: number };
  files: Record<string, string>;
}

function fail(message: string): never {
  throw new Error(`Release verification failed: ${message}`);
}

export async function verifyRelease(options: VerifyOptions) {
  const { tarball, bundle, tag, policy = releasePolicy, verifyBundle = verifyBundleWithTrustRoot } = options;
  if (!/^v\d+\.\d+\.\d+$/.test(tag)) fail(`tag ${tag} is not vX.Y.Z`);
  const version = tag.slice(1);
  const { certificate, statement } = await verifyBundle(bundle);
  const repositoryUrl = `https://github.com/${policy.repository}`;
  const expected: [string, string][] = [
    ['san', `${repositoryUrl}/${WORKFLOW_FILE}@refs/tags/${tag}`],
    ['issuer', OIDC_ISSUER],
    ['repositoryUrl', repositoryUrl],
    ['ref', `refs/tags/${tag}`],
    ['repositoryId', policy.repositoryId],
    ['ownerId', policy.ownerId],
    ['runnerEnvironment', 'github-hosted'],
  ];
  for (const [field, value] of expected) {
    if (certificate[field] !== value) fail(`certificate ${field} does not match`);
  }
  if (statement._type !== 'https://in-toto.io/Statement/v1' || statement.predicateType !== 'https://slsa.dev/provenance/v1') {
    fail('the statement is not SLSA provenance v1');
  }
  const assetName = `${PRODUCT_NAME}-${version}.tar.gz`;
  const digest = sha256(tarball);
  if (!statement.subject.some((subject) => subject.name === assetName && subject.digest?.sha256 === digest)) {
    fail('the statement does not name this tarball and its hash');
  }

  const entries = await readTar(tarball);
  const files = new Map(entries.filter((entry) => entry.type === 'file').map((entry) => [entry.path, entry.bytes!]));
  const manifestBytes = files.get('manifest.json');
  if (!manifestBytes) fail('the archive has no manifest.json');
  const manifest = JSON.parse(manifestBytes.toString('utf8')) as ReleaseManifest;
  if (manifest.name !== PRODUCT_NAME || manifest.version !== version) fail('the manifest name or version does not match the tag');
  if (!Number.isInteger(manifest.protocol?.min) || !Number.isInteger(manifest.protocol?.max)) fail('the manifest has no protocol range');
  const listed = Object.keys(manifest.files ?? {});
  if (listed.length !== files.size - 1) fail('the manifest does not list every file');
  for (const path of listed) {
    const bytes = path === 'manifest.json' ? undefined : files.get(path);
    if (!bytes || sha256(bytes) !== manifest.files[path]) fail(`file ${path} does not match the manifest`);
  }
  return { manifest, files, entries };
}
