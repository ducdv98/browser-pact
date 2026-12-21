import { cp, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import pkg from '../package.json' with { type: 'json' };
import { EXTENSION_PUBLIC_KEY, PRODUCT_NAME } from '../shared/identity.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const dist = new URL('../dist/extension/', import.meta.url);
const manifest = {
  manifest_version: 3,
  name: PRODUCT_NAME,
  version: pkg.version,
  minimum_chrome_version: '125',
  key: EXTENSION_PUBLIC_KEY,
  permissions: [
    'debugger', 'tabs', 'tabGroups', 'storage', 'nativeMessaging', 'scripting',
    'webNavigation', 'alarms', 'downloads', 'sidePanel', 'clipboardWrite',
  ],
  optional_permissions: ['notifications'],
  host_permissions: ['<all_urls>'],
  background: { service_worker: 'background.js', type: 'module' },
  content_scripts: [{
    js: ['overlay.js'],
    matches: ['<all_urls>'],
    run_at: 'document_start',
    all_frames: true,
    match_about_blank: true,
    match_origin_as_fallback: true,
  }],
  side_panel: { default_path: 'panel.html' },
  action: {
    default_title: 'Open Spaces',
    default_icon: Object.fromEntries([16, 32, 48, 128].map((size) => [size, `icon-${size}.png`])),
  },
  commands: {
    'toggle-control': { suggested_key: { default: 'Alt+Shift+E' }, description: 'Take over or give back' },
    'open-overview': { suggested_key: { default: 'Alt+Shift+S' }, description: 'Open Spaces' },
    'open-panel': { suggested_key: { default: 'Alt+Shift+R' }, description: 'Open the side panel' },
  },
};

await build({
  absWorkingDir: root,
  entryPoints: {
    background: 'extension/src/background/main.ts',
    overlay: 'extension/src/overlay.ts',
    overview: 'extension/src/overview/overview.ts',
    panel: 'extension/src/panel/panel.ts',
  },
  bundle: true,
  target: 'chrome125',
  outdir: fileURLToPath(dist),
});
await cp(new URL('../extension/assets/', import.meta.url), dist, { recursive: true });
for (const file of ['overview.html', 'overview.css']) {
  await cp(new URL(`../extension/src/overview/${file}`, import.meta.url), new URL(file, dist));
}
await cp(new URL('../extension/src/panel/panel.css', import.meta.url), new URL('panel.css', dist));
await writeFile(new URL('manifest.json', dist), JSON.stringify(manifest, null, 2) + '\n');
