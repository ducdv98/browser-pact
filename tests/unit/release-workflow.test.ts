import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { releaseWorkflowFile } from '../../scripts/g5-files.ts';
import { PRODUCT_NAME } from '../../shared/identity.ts';
import { PROTOCOL_VERSION } from '../../shared/protocol.ts';
import { assetName, fakeSigner, fakeVerifier, installFolders, policy, releaseDirectory, sha256 } from './g5-fixtures.ts';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const versionModule = '../../shared/version.ts';
const buildModule = '../../scripts/build-release.ts';
const tarModule = '../../shared/tar.ts';
const noticesModule = '../../scripts/licence-notices.ts';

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
  // A file that an earlier build left behind must not get into the release.
  const leftover = join(repo, 'dist/extension/leftover-of-test.js');
  mkdirSync(dirname(leftover), { recursive: true });
  writeFileSync(leftover, '');
  t.after(() => rmSync(leftover, { force: true }));
  const second = await build(releaseDirectory(t));
  assert.equal(basename(first.tarballPath), assetName(VERSION));
  assert.equal(basename(second.tarballPath), assetName(VERSION));
  const bytes = readFileSync(first.tarballPath);
  // Not deepEqual: its report of two different tarballs takes minutes.
  assert.ok(readFileSync(second.tarballPath).equals(bytes), 'both builds give the same bytes');
  const entries = await readTar(bytes);
  const files = new Map(entries.filter((entry) => entry.type === 'file').map((entry) => [entry.path, entry.bytes!]));
  for (const path of ['broker.mjs', 'mcp/server.mjs', 'mcp/run-worker.mjs', 'mcp/recording-player.html',
    'bin/recover.mjs', 'extension/manifest.json', 'manifest.json']) {
    assert.ok(files.get(path)?.length, path);
  }
  assert.deepEqual(files.get('LICENSE'), readFileSync(join(repo, 'LICENSE')), 'the release holds the licence file');
  assert.equal(files.has('extension/leftover-of-test.js'), false);
  const manifest = JSON.parse(files.get('manifest.json')!.toString());
  assert.equal(manifest.name, PRODUCT_NAME);
  assert.equal(manifest.version, VERSION);
  assert.equal(manifest.protocol.max, PROTOCOL_VERSION);
  assert.ok(Number.isInteger(manifest.protocol.min) && manifest.protocol.min <= PROTOCOL_VERSION);
  files.delete('manifest.json');
  assert.deepEqual(manifest.files, Object.fromEntries([...files].map(([path, bytes]) => [path, sha256(bytes)])));
  assert.equal(JSON.parse(files.get('extension/manifest.json')!.toString()).version, VERSION);
});

test('the release carries the licence of every library in its bundles, and still verifies and installs', async (t) => {
  const { buildRelease }: { buildRelease: BuildRelease } = await import(buildModule);
  const { VERSION }: { VERSION: string } = await import(versionModule);
  const { verifyRelease } = await import('../../broker/update-verify.ts');
  const { runInstall } = await import('../../broker/install.ts');
  const { tarballPath } = await buildRelease({ outputDir: releaseDirectory(t), tag: `v${VERSION}` });
  const tarball = readFileSync(tarballPath);
  const tag = `v${VERSION}`;
  const { files } = await verifyRelease({ tarball, bundle: fakeSigner(tarball, tag).bytes, tag, policy, verifyBundle: fakeVerifier });

  // The bundler writes the path of each source file above its code, so the bundles themselves say what they hold.
  const bundled = new Set<string>();
  for (const [path, bytes] of files) {
    if (!/\.m?js$/.test(path)) continue;
    for (const [, directory] of bytes.toString().matchAll(/^\s*\/\/ (\S*\bnode_modules\/(?:@[^/\s]+\/)?[^/\s]+)\//gm)) bundled.add(directory);
  }
  assert.ok(bundled.has('node_modules/zod') && bundled.has('node_modules/@sigstore/verify'), 'the bundles name their libraries');
  const notices = files.get('THIRD-PARTY-NOTICES.txt')?.toString();
  assert.ok(notices, 'the release holds the notices');
  const expected = [...bundled].map((directory) => {
    const { name, version, license } = JSON.parse(readFileSync(join(repo, directory, 'package.json'), 'utf8'));
    return `${name} ${version}\nLicence: ${license}`;
  });
  const sections = notices.split(/^={80}\n/m).slice(1);
  assert.deepEqual(sections.map((section) => section.split('\n', 2).join('\n')).sort(), expected.sort());
  for (const section of sections) assert.match(section, /Copyright/, section.slice(0, 80));
  for (const directory of bundled) {
    const licence = join(repo, directory, 'LICENSE');
    if (directory === 'node_modules/@sigstore/verify' && !existsSync(licence)) continue; // Published without one.
    const { name, version } = JSON.parse(readFileSync(join(repo, directory, 'package.json'), 'utf8'));
    const section = sections.find((text) => text.startsWith(`${name} ${version}\n`));
    assert.ok(section?.includes(readFileSync(licence, 'utf8').replaceAll('\r\n', '\n').trim()), `${name} has its full licence text`);
  }
  assert.match(sections.find((text) => text.startsWith('@sigstore/verify '))!, /END OF TERMS AND CONDITIONS/);

  const { home, hostDir, checkout, userHome } = installFolders(t);
  const result = await runInstall(['--home', home, '--host-dir', hostDir, '--browser', 'chrome'], {
    checkout, userHome, platform: 'linux', env: {}, releaseArchive: tarball,
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(readFileSync(join(home, 'current/THIRD-PARTY-NOTICES.txt'), 'utf8'), notices);
});

const mitText = readFileSync(join(repo, 'LICENSE'), 'utf8');
const bsdTwoClauseText = 'Redistribution and use in source and binary forms\nEVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.\n';

/** Notices for libraries in a temporary folder. Each key is a library folder, with its package.json and other files. */
async function fixtureNotices(t: TestContext, libraries: Record<string, { info: object; files?: Record<string, string>; source?: string; bytes?: number }>) {
  const { licenceNotices }: {
    licenceNotices(root: string, metafiles: { outputs: Record<string, { inputs: Record<string, { bytesInOutput: number }> }> }[]): Promise<string>;
  } = await import(noticesModule);
  const root = releaseDirectory(t);
  const inputs: Record<string, { bytesInOutput: number }> = { 'broker/broker.ts': { bytesInOutput: 10 } };
  for (const [path, { info, files = {}, source = '', bytes = 10 }] of Object.entries(libraries)) {
    for (const [file, text] of Object.entries({ 'package.json': JSON.stringify(info), 'dist/index.js': source, ...files })) {
      mkdirSync(dirname(join(root, path, file)), { recursive: true });
      writeFileSync(join(root, path, file), text);
    }
    inputs[`${path}/dist/index.js`] = { bytesInOutput: bytes };
  }
  return licenceNotices(root, [{ outputs: { 'out.js': { inputs } } }]);
}

test('the notices hold licence and notice files of what was bundled, also of a nested second version', async (t) => {
  const text = await fixtureNotices(t, {
    'node_modules/one': { info: { name: 'one', version: '1.0.0', license: 'MIT' }, files: { 'LICENSE.md': mitText, NOTICE: 'Made by Fixture' } },
    'node_modules/@a/two/node_modules/one': { info: { name: 'one', version: '2.0.0', license: 'MIT' }, files: { license: mitText } },
    'node_modules/unused': { info: { name: 'unused', version: '1.0.0', license: 'GPL-3.0' }, bytes: 0 },
  });
  assert.match(text, /^one 1\.0\.0$/m);
  assert.match(text, /^one 2\.0\.0$/m);
  assert.match(text, /Made by Fixture/);
  assert.doesNotMatch(text, /unused|@a\/two/);
});

test('the notices name the copyright holders and adapted code of the bundled source files', async (t) => {
  const source = '/*\nCopyright 2025 Another Holder.\n*/\n// Adapted from elsewhere (MIT).\nconst text = 1; // plain\n';
  const text = await fixtureNotices(t, {
    'node_modules/one': { info: { name: 'one', version: '1.0.0', license: 'MIT' }, files: { LICENSE: mitText }, source },
  });
  assert.match(text, /^Adapted from elsewhere \(MIT\)\.\nCopyright 2025 Another Holder\.$/m);
  assert.doesNotMatch(text, /plain/);
});

test('the build refuses a bundled file from outside the project', async () => {
  const { licenceNotices } = await import('../../scripts/licence-notices.ts');
  await assert.rejects(licenceNotices(repo, [{ outputs: { 'out.js': {
    bytes: 1, imports: [], exports: [], inputs: { '../linked/index.js': { bytesInOutput: 1 } },
  } } }]), /linked\/index\.js is outside/);
});

test('a library without its own licence file takes it only from a bundled library of the same repository and licence', async (t) => {
  const repository = { type: 'git', url: 'git+https://example.com/shared.git' };
  const sibling = { info: { name: 'sibling', version: '1.0.0', license: 'MIT', repository }, files: { LICENSE: mitText } };
  const bare = { name: 'bare', version: '1.0.0', license: 'MIT', repository };
  const text = await fixtureNotices(t, { 'node_modules/bare': { info: bare }, 'node_modules/sibling': sibling });
  assert.equal(text.split(mitText.trim()).length - 1, 2);
  assert.match(text, /^bare 1\.0\.0$[\s\S]*from sibling 1\.0\.0[\s\S]*^sibling 1\.0\.0$/m);
  for (const change of [{ repository: { url: 'https://example.com/other.git' } }, { repository: undefined }, { license: 'ISC' }]) {
    await assert.rejects(fixtureNotices(t, {
      'node_modules/bare': { info: { ...bare, ...change } }, 'node_modules/sibling': sibling,
    }), /bare 1\.0\.0.*licence text/);
  }
  await assert.rejects(fixtureNotices(t, {
    'node_modules/bare': { info: bare, files: { LICENSE: '' } }, 'node_modules/sibling': sibling,
  }), /bare 1\.0\.0.*licence text/, 'an empty licence file is not a missing one');
});

test('the build refuses a bundled library without a licence text or with a licence that is not allowed', async (t) => {
  for (const [info, files, reason] of [
    [{ license: 'MIT' }, {}, /licence text/],
    [{ license: 'MIT' }, { NOTICE: 'Made by Fixture' }, /licence text/],
    [{ license: 'MIT' }, { LICENSE: '' }, /licence text/],
    [{ license: 'MIT' }, { LICENSE: 'See the website.' }, /licence text/],
    [{ license: 'MIT' }, { LICENSE: 'Permission is hereby granted, free of charge' }, /licence text/],
    [{ license: 'MIT' }, { NOTICE: mitText }, /licence text/],
    [{ license: 'BSD-3-Clause' }, { LICENSE: bsdTwoClauseText }, /licence text/],
    [{ license: 'GPL-3.0' }, { LICENSE: mitText }, /GPL-3\.0.*not allowed/],
    [{}, { LICENSE: mitText }, /not allowed/],
  ] as [object, Record<string, string>, RegExp][]) {
    await assert.rejects(fixtureNotices(t, { 'node_modules/one': { info: { name: 'one', version: '1.0.0', ...info }, files } }), reason);
  }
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
