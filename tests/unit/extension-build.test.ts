import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildExtension } from '../../scripts/build-extension.ts';
import { EXTENSION_PUBLIC_KEY } from '../../shared/identity.ts';

test('buildExtension writes separate loadable Chrome and Firefox bundles', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'browser-pact-build-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const chrome = join(root, 'extension');
  const firefox = join(root, 'extension-firefox');
  await buildExtension(chrome);
  await buildExtension(firefox, 'firefox');

  const chromeManifest = JSON.parse(await readFile(join(chrome, 'manifest.json'), 'utf8'));
  assert.deepEqual(chromeManifest.background, { service_worker: 'background.js', type: 'module' });
  assert.equal(chromeManifest.key, EXTENSION_PUBLIC_KEY);
  assert.ok(chromeManifest.permissions.includes('debugger'));
  assert.equal(chromeManifest.side_panel.default_path, 'panel.html');
  for (const file of ['background.js', 'overlay.js', 'overview.js', 'panel.js']) {
    assert.ok((await stat(join(chrome, file))).size > 0);
  }

  const manifest = JSON.parse(await readFile(join(firefox, 'manifest.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.background, { scripts: ['background.js'], persistent: false });
  assert.equal(manifest.sidebar_action.default_panel, 'panel.html');
  assert.equal(manifest.browser_specific_settings.gecko.id, 'browser-pact@browser-pact.dev');
  for (const key of ['key', 'minimum_chrome_version', 'side_panel', 'content_scripts']) assert.ok(!(key in manifest), key);
  for (const permission of ['debugger', 'sidePanel', 'offscreen']) assert.ok(!manifest.permissions.includes(permission));

  const background = await readFile(join(firefox, 'background.js'), 'utf8');
  const overview = await readFile(join(firefox, 'overview.js'), 'utf8');
  assert.doesNotMatch(background + overview, /chrome\.(?:debugger|sidePanel|offscreen)|new OffscreenCanvas|setAccessLevel|chrome-extension:\/\//);
  for (const file of ['overview.html', 'overview.css', 'panel.html', 'panel.css', 'icon-32.png']) {
    assert.ok((await stat(join(firefox, file))).size > 0);
  }
});
