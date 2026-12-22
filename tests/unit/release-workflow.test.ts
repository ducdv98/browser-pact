import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { releaseWorkflowFile } from '../../scripts/g5-files.ts';
import { PRODUCT_NAME } from '../../shared/identity.ts';
import { PROTOCOL_VERSION } from '../../shared/protocol.ts';
import { assetName, releaseDirectory, sha256 } from './g5-fixtures.ts';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const versionModule = '../../shared/version.ts';
const buildModule = '../../scripts/build-release.ts';
const tarModule = '../../shared/tar.ts';

test('package, extension and the shared release version agree', async () => {
  const { VERSION }: { VERSION: string } = await import(versionModule);
  assert.match(VERSION, /^\d+\.\d+\.\d+$/);
  for (const path of ['package.json', 'extension/manifest.json']) {
    assert.equal(JSON.parse(readFileSync(join(repo, path), 'utf8')).version, VERSION, path);
  }
});

type BuildRelease = (options: { outputDir: string; tag: string }) => Promise<{ tarballPath: string }>;

test('release builds are reproducible and the manifest covers the standalone runtime', async (t) => {
  const { buildRelease }: { buildRelease: BuildRelease } = await import(buildModule);
  const { VERSION }: { VERSION: string } = await import(versionModule);
  const { readTar }: {
    readTar(bytes: Buffer): Promise<{ path: string; type: string; bytes?: Buffer }[]>;
  } = await import(tarModule);
  const build = (outputDir: string) => buildRelease({ outputDir, tag: `v${VERSION}` });
  const first = await build(releaseDirectory(t));
  const second = await build(releaseDirectory(t));
  assert.equal(basename(first.tarballPath), assetName(VERSION));
  assert.equal(basename(second.tarballPath), assetName(VERSION));
  const bytes = readFileSync(first.tarballPath);
  assert.deepEqual(readFileSync(second.tarballPath), bytes);
  const entries = await readTar(bytes);
  const files = new Map(entries.filter((entry) => entry.type === 'file').map((entry) => [entry.path, entry.bytes!]));
  for (const path of ['broker.mjs', 'mcp/server.mjs', 'mcp/run-worker.mjs', 'mcp/recording-player.html',
    'bin/recover.mjs', 'extension/manifest.json', 'manifest.json']) {
    assert.ok(files.get(path)?.length, path);
  }
  assert.deepEqual(files.get('LICENSE'), readFileSync(join(repo, 'LICENSE')), 'the release holds the licence file');
  const manifest = JSON.parse(files.get('manifest.json')!.toString());
  assert.equal(manifest.name, PRODUCT_NAME);
  assert.equal(manifest.version, VERSION);
  assert.equal(manifest.protocol.max, PROTOCOL_VERSION);
  assert.ok(Number.isInteger(manifest.protocol.min) && manifest.protocol.min <= PROTOCOL_VERSION);
  files.delete('manifest.json');
  assert.deepEqual(manifest.files, Object.fromEntries([...files].map(([path, bytes]) => [path, sha256(bytes)])));
  assert.equal(JSON.parse(files.get('extension/manifest.json')!.toString()).version, VERSION);
});

test('release build refuses a tag that differs from the release version', async (t) => {
  const { buildRelease }: { buildRelease: BuildRelease } = await import(buildModule);
  const { VERSION }: { VERSION: string } = await import(versionModule);
  const wrong = VERSION === '0.0.1' ? '0.0.2' : '0.0.1';
  await assert.rejects(buildRelease({ outputDir: releaseDirectory(t), tag: `v${wrong}` }), /tag|version/i);
});

test('tag workflow isolates build, attestation, verification and publication', () => {
  const source = readFileSync(join(repo, releaseWorkflowFile), 'utf8');
  const jobsHeader = source.match(/^jobs:\s*$/m);
  assert.ok(jobsHeader, 'release workflow declares jobs');
  const workflow = source.slice(0, jobsHeader.index);
  assert.match(workflow, /\bpush:/);
  assert.match(workflow, /\btags:/);
  assert.match(workflow, /v[\[*0-9]/);
  assert.doesNotMatch(workflow, /:\s*write(?:-all)?\b/);
  const listing = source.slice(jobsHeader.index! + jobsHeader[0].length).replace(/^\s*\r?\n/, '');
  const blocks = new Map([...listing.matchAll(/^ {2}([\w-]+):[^\S\n]*\n([\s\S]*?)(?=^ {0,2}\w[\w-]*:|$(?![\s\S]))/gm)]
    .map((match) => [match[1], match[2]]));
  assert.deepEqual([...blocks.keys()].sort(), ['attest', 'build', 'publish', 'verify']);
  const build = blocks.get('build')!;
  const attest = blocks.get('attest')!;
  const verify = blocks.get('verify')!;
  const publish = blocks.get('publish')!;
  const permissions = (job: string) => (job.match(/^ {4}permissions:[^\S\n]*\n((?: {6}[^\n]+\n?)+)/m)?.[1] ?? '')
    .trim().split(/\n/).map((line) => line.trim()).filter(Boolean).sort();
  assert.deepEqual(permissions(build), ['contents: read']);
  assert.deepEqual(permissions(attest), ['attestations: write', 'id-token: write']);
  assert.deepEqual(permissions(verify), ['contents: read']);
  assert.deepEqual(permissions(publish), ['contents: write']);

  function needs(job: string, previous: string) {
    const dependencies = job.match(/^ {4}needs:[ \t]*(.*(?:\n {6}- [^\n]+)*)/m)?.[1] ?? '';
    assert.ok(dependencies.match(/[\w-]+/g)?.includes(previous), `expected a dependency on ${previous}`);
  }
  needs(attest, 'build');
  needs(verify, 'attest');
  needs(publish, 'verify');

  const ancestor = build.split('\n').find((line) => /git merge-base --is-ancestor/.test(line));
  assert.ok(ancestor && /\borigin\/main\b/.test(ancestor), 'build verifies ancestry against origin/main');
  assert.doesNotMatch(ancestor, /\|\|\s*(true|:)|;\s*true/);
  const install = build.search(/npm ci .*--ignore-scripts\b/);
  assert.ok(install >= 0 && build.indexOf(ancestor) < install);
  assert.match(build, /npm run typecheck/);
  assert.match(build, /npm (?:test|run test(?::ci)?\b)/);
  assert.match(build, /build-release\.(?:mjs|ts)|npm run build:release/);
  assert.match(attest, /uses:\s*actions\/attest-build-provenance@[a-f0-9]{40}\b/i);
  assert.doesNotMatch(attest, /actions\/checkout|\bnpm\b|\bnpx\b/);
  assert.doesNotMatch(publish, /actions\/checkout|\bnpm\b|\bnpx\b/);
  const verifiesAt = verify.search(/verify-release\.(?:mjs|ts)/);
  assert.ok(verifiesAt >= 0 && verifiesAt < verify.search(/smoke-release\.(?:mjs|ts)/));
  assert.match(publish, /gh release create/);
  assert.match(publish, /\.tar\.gz\b/);
  assert.match(publish, /\.sigstore\.json\b/);
  for (const [, version] of source.matchAll(/\buses:\s*[^\s@]+@([^\s#]+)/g)) {
    assert.match(version, /^[a-f0-9]{40}$/i, 'external release actions are pinned by commit SHA');
  }
});
