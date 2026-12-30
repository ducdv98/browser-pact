import { cp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import manifestSource from '../extension/manifest.json' with { type: 'json' };
import { EXTENSION_PUBLIC_KEY, FIREFOX_EXTENSION_ID } from '../shared/identity.ts';

const root = fileURLToPath(new URL('../', import.meta.url));

const firefoxManifest = {
  manifest_version: manifestSource.manifest_version,
  name: manifestSource.name,
  version: manifestSource.version,
  browser_specific_settings: {
    gecko: { id: FIREFOX_EXTENSION_ID, strict_min_version: '162.0' },
  },
  // `sessions` marks the windows of Spaces, which tells an extension reload from a Firefox restart.
  permissions: ['tabs', 'storage', 'nativeMessaging', 'webNavigation', 'scripting', 'alarms', 'sessions'],
  host_permissions: ['<all_urls>'],
  background: { scripts: ['background.js'], persistent: false },
  sidebar_action: { default_panel: 'panel.html', default_title: 'browser-pact', open_at_install: false },
  action: manifestSource.action,
  // On Linux, Alt+Shift with a letter of the menu bar opens that menu (E is Edit, S is History) instead.
  commands: {
    'toggle-control': { ...manifestSource.commands['toggle-control'], suggested_key: { default: 'Alt+Shift+K' } },
    'open-overview': { ...manifestSource.commands['open-overview'], suggested_key: { default: 'Alt+Shift+O' } },
    // Firefox runs this one itself, so the page gets the key too. On an Alt+Shift key, a page's access key would act first,
    // moving the focus under an Agent that types, and the sidebar would stay shut. Alt+Ctrl keys are no access keys.
    'open-panel': { ...manifestSource.commands['open-panel'], suggested_key: { default: 'Ctrl+Alt+Y' } },
  },
};

/** Builds the extension into a folder and returns the bundler's report of what went into it. */
export async function buildExtension(directory?: string, browser: 'chrome' | 'firefox' = 'chrome') {
  const firefox = browser === 'firefox';
  directory ??= join(root, firefox ? 'dist/extension-firefox' : 'dist/extension');
  const manifest = firefox ? firefoxManifest : { ...manifestSource, key: EXTENSION_PUBLIC_KEY };

  const { metafile } = await build({
    absWorkingDir: root,
    entryPoints: {
      background: 'extension/src/background/main.ts',
      overlay: 'extension/src/overlay.ts',
      overview: 'extension/src/overview/overview.ts',
      panel: 'extension/src/panel/panel.ts',
    },
    bundle: true,
    target: firefox ? 'firefox162' : 'chrome125',
    ...(firefox && { conditions: ['firefox'] }),
    outdir: directory,
    metafile: true,
  });
  await cp(new URL('../extension/assets/', import.meta.url), directory, { recursive: true });
  for (const file of ['overview.html', 'overview.css']) {
    await cp(new URL(`../extension/src/overview/${file}`, import.meta.url), join(directory, file));
  }
  await cp(new URL('../extension/src/panel/panel.css', import.meta.url), join(directory, 'panel.css'));
  if (firefox) {
    await cp(new URL('../extension/src/browser/firefox-tab.html', import.meta.url), join(directory, 'firefox-tab.html'));
    await cp(new URL('../extension/src/browser/firefox-overlay.css', import.meta.url), join(directory, 'overlay.css'));
  }
  await writeFile(join(directory, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return metafile;
}

if (import.meta.main) await Promise.all([buildExtension(), buildExtension(undefined, 'firefox')]);
