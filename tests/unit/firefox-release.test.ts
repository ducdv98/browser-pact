import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { runInstall } from '../../broker/install.ts';
import { replaceExtensionFolder } from '../../broker/update-layout.ts';
import { readVersionFiles } from '../../broker/update-switch.ts';
import { buildRelease } from '../../scripts/build-release.ts';
import { FIREFOX_EXTENSION_ID } from '../../shared/identity.ts';
import { VERSION } from '../../shared/version.ts';
import { installFolders, releaseDirectory } from './g5-fixtures.ts';

test('a release holds the Firefox extension and the Session holder, installs them and replaces both on an update', async (t) => {
  const { tarballPath, manifest } = await buildRelease({ outputDir: releaseDirectory(t), tag: `v${VERSION}` });
  for (const path of ['extension-firefox/manifest.json', 'extension-firefox/background.js',
    'extension-firefox/overlay.js', 'firefox/session-holder.mjs']) assert.ok(path in manifest.files, path);

  const { home, hostDir, checkout, userHome } = installFolders(t);
  const context = { platform: 'linux' as const, userHome, env: {}, checkout, releaseArchive: readFileSync(tarballPath) };
  const install = await runInstall(['--home', home, '--host-dir', hostDir, '--no-mcp-config'], context);
  assert.equal(install.exitCode, 0, install.stderr);
  const json = (path: string) => JSON.parse(readFileSync(join(home, path), 'utf8'));
  assert.equal(json('extension-firefox/manifest.json').browser_specific_settings.gecko.id, FIREFOX_EXTENSION_ID);
  assert.deepEqual(json('extension-firefox/release.json'), { version: VERSION, layout: 'release' });

  // The update and its rollback put a version's files back through this one step.
  const files = readVersionFiles(home, VERSION);
  writeFileSync(join(home, 'extension-firefox/stale'), '');
  await replaceExtensionFolder(home, '9.9.9', files);
  assert.ok(!existsSync(join(home, 'extension-firefox/stale')));
  assert.equal(json('extension-firefox/release.json').version, '9.9.9');
  assert.equal(json('extension/release.json').version, '9.9.9');

  const uninstall = await runInstall(['--home', home, '--host-dir', hostDir, '--no-mcp-config', '--uninstall'], context);
  assert.equal(uninstall.exitCode, 0, uninstall.stderr);
  assert.ok(!existsSync(join(home, 'extension-firefox')));
});

test('the installer refuses a Firefox extension folder that it did not make', async (t) => {
  const { tarballPath } = await buildRelease({ outputDir: releaseDirectory(t), tag: `v${VERSION}` });
  const { home, hostDir, checkout, userHome } = installFolders(t);
  const { mkdirSync } = await import('node:fs');
  mkdirSync(join(home, 'extension-firefox'), { recursive: true });
  writeFileSync(join(home, 'extension-firefox/mine'), '');
  const install = await runInstall(['--home', home, '--host-dir', hostDir, '--no-mcp-config'],
    { platform: 'linux', userHome, env: {}, checkout, releaseArchive: readFileSync(tarballPath) });
  assert.equal(install.exitCode, 1);
  assert.match(install.stderr, /extension-firefox has no release\.json/);
  assert.ok(existsSync(join(home, 'extension-firefox/mine')));
});
