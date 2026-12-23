import { cp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { EXTENSION_PUBLIC_KEY } from '../shared/identity.ts';

const readJson = async (url: URL) => JSON.parse(await readFile(url, 'utf8')) as Record<string, unknown>;

const root = fileURLToPath(new URL('../', import.meta.url));

/** Builds the extension into a folder and returns the bundler's report of what went into it. */
export async function buildExtension(directory = join(root, 'dist/extension')) {
  const manifest = {
    ...(await readJson(new URL('../extension/manifest.json', import.meta.url))),
    key: EXTENSION_PUBLIC_KEY,
  };

  const { metafile } = await build({
    absWorkingDir: root,
    entryPoints: {
      background: 'extension/src/background/main.ts',
      overlay: 'extension/src/overlay.ts',
      overview: 'extension/src/overview/overview.ts',
      panel: 'extension/src/panel/panel.ts',
    },
    bundle: true,
    target: 'chrome125',
    outdir: directory,
    metafile: true,
  });
  await cp(new URL('../extension/assets/', import.meta.url), directory, { recursive: true });
  for (const file of ['overview.html', 'overview.css']) {
    await cp(new URL(`../extension/src/overview/${file}`, import.meta.url), join(directory, file));
  }
  await cp(new URL('../extension/src/panel/panel.css', import.meta.url), join(directory, 'panel.css'));
  await writeFile(join(directory, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return metafile;
}

if (import.meta.main) await buildExtension();
