import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { gzipSync } from 'node:zlib';
import { EXTENSION_PUBLIC_KEY } from '../../shared/identity.ts';
import { PROTOCOL_VERSION } from '../../shared/protocol.ts';

export function releaseDirectory(t: TestContext) {
  const directory = mkdtempSync('/tmp/bp-g5-');
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

export type TarFixtureEntry = { path: string; bytes?: Buffer; type?: string; link?: string };

export function tarFixture(entries: readonly TarFixtureEntry[]): Buffer {
  const blocks: Buffer[] = [];
  for (const { path, bytes = Buffer.alloc(0), type = '0', link = '' } of entries) {
    const header = Buffer.alloc(512);
    function octal(value: number, offset: number, length: number) {
      header.write(value.toString(8).padStart(length - 1, '0'), offset, length - 1, 'ascii');
    }
    header.write(path, 0, 100);
    octal(type === '5' ? 0o700 : 0o600, 100, 8);
    octal(0, 108, 8);
    octal(0, 116, 8);
    octal(bytes.length, 124, 12);
    octal(0, 136, 12);
    header.fill(0x20, 148, 156);
    header.write(type, 156);
    header.write(link, 157, 100);
    header.write('ustar\0', 257);
    header.write('00', 263);
    const checksum = header.reduce((sum, byte) => sum + byte, 0);
    header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148);
    blocks.push(header, bytes, Buffer.alloc((512 - (bytes.length % 512)) % 512));
  }
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}

export const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
export const assetName = (version: string) => `browser-pact-${version}.tar.gz`;

export function releaseArchive(version = '0.0.2', changes: { badHash?: boolean; manifestVersion?: string } = {}) {
  const files = {
    'broker.mjs': Buffer.from(`export const version = '${version}';\n`),
    'mcp/server.mjs': Buffer.from('export {};\n'),
    'mcp/run-worker.mjs': Buffer.from('export {};\n'),
    'mcp/recording-player.html': Buffer.from('<title>Recording player</title>'),
    'bin/recover.mjs': Buffer.from('export {};\n'),
    'extension/manifest.json': Buffer.from(JSON.stringify({
      name: 'browser-pact', manifest_version: 3, version, key: EXTENSION_PUBLIC_KEY,
    })),
  };
  const hashes = Object.fromEntries(Object.entries(files).map(([path, bytes]) => [path, sha256(bytes)]));
  if (changes.badHash) hashes['broker.mjs'] = '0'.repeat(64);
  const manifest = {
    name: 'browser-pact', version: changes.manifestVersion ?? version,
    protocol: { min: PROTOCOL_VERSION - 1, max: PROTOCOL_VERSION }, files: hashes,
  };
  return tarFixture([
    ...Object.entries(files).map(([path, bytes]) => ({ path, bytes })),
    { path: 'manifest.json', bytes: Buffer.from(JSON.stringify(manifest)) },
  ]);
}

export function installFolders(t: TestContext) {
  const directory = releaseDirectory(t);
  const home = join(directory, 'state');
  const hostDir = join(directory, 'native-hosts');
  const checkout = join(directory, 'checkout');
  const userHome = join(directory, 'person');
  mkdirSync(checkout);
  mkdirSync(userHome);
  return { directory, home, hostDir, checkout, userHome };
}

export interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export const now = Date.parse('2026-01-02T00:00:00Z');
export const minute = 60_000;
export const day = 24 * 60 * minute;
export const repository = 'octo-fixtures/browser-pact';
export const policy = { repository, repositoryId: '123456', ownerId: '654321' };

export function fakeSigner(tarball: Buffer, tag = 'v0.0.2') {
  const repositoryUrl = `https://github.com/${repository}`;
  const ref = `refs/tags/${tag}`;
  const bytes = Buffer.from(JSON.stringify({
    certificate: {
      san: `${repositoryUrl}/.github/workflows/release.yml@${ref}`,
      issuer: 'https://token.actions.githubusercontent.com',
      repositoryUrl, ref, repositoryId: policy.repositoryId, ownerId: policy.ownerId,
      runnerEnvironment: 'github-hosted',
    },
    statement: {
      _type: 'https://in-toto.io/Statement/v1',
      predicateType: 'https://slsa.dev/provenance/v1',
      subject: [{ name: assetName(tag.slice(1)), digest: { sha256: sha256(tarball) } }],
    },
  }));
  return { bytes, evidence: JSON.parse(bytes.toString()) as SignedEvidence };
}

export interface SignedEvidence {
  certificate: Record<string, string>;
  statement: { _type: string; predicateType: string; subject: { name: string; digest: { sha256: string } }[] };
}

// Only the external signature and trust-root verification is substituted.
export async function fakeVerifier(bundle: Buffer): Promise<SignedEvidence> {
  return JSON.parse(bundle.toString()) as SignedEvidence;
}

export function githubRelease(version = '0.0.2') {
  const name = assetName(version);
  return {
    tag_name: `v${version}`, draft: false, prerelease: false,
    published_at: new Date(now - 6 * 60 * minute).toISOString(),
    assets: [name, `${name}.sigstore.json`].map((asset) => ({
      name: asset, browser_download_url: `https://github.com/${repository}/releases/download/v${version}/${asset}`,
    })),
  };
}

export function fakeGitHub(options: {
  release?: ReturnType<typeof githubRelease>; tarball?: Buffer; bundle?: Buffer;
} = {}) {
  const release = options.release ?? githubRelease();
  const tarball = options.tarball ?? releaseArchive(release.tag_name.slice(1));
  const bundle = options.bundle ?? fakeSigner(tarball, release.tag_name).bytes;
  const requests: { url: string; headers: Record<string, string>; redirect?: RequestRedirect }[] = [];
  const latest = `https://api.github.com/repos/${repository}/releases/latest`;
  const assets = new Map([
    [`https://github.com/${repository}/releases/download/${release.tag_name}/${assetName(release.tag_name.slice(1))}`, tarball],
    [`https://github.com/${repository}/releases/download/${release.tag_name}/${assetName(release.tag_name.slice(1))}.sigstore.json`, bundle],
  ]);
  const fetchAsset: typeof fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    requests.push({ url, headers: Object.fromEntries(headers), redirect: init?.redirect });
    if (url === latest) return Response.json(release);
    const body = assets.get(url);
    return body ? new Response(Uint8Array.from(body)) : new Response(null, { status: 404 });
  };
  return { fetchAsset, requests };
}
