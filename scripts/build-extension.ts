import { cp, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { EXTENSION_PUBLIC_KEY } from '../shared/identity.ts';

const readJson = async (url: URL) => JSON.parse(await readFile(url, 'utf8')) as Record<string, unknown>;

const root = fileURLToPath(new URL('../', import.meta.url));
const dist = new URL('../dist/extension/', import.meta.url);

/** Builds the extension into dist/extension and returns the bundler's report of what went into it. */
export async function buildExtension() {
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
    outdir: fileURLToPath(dist),
    metafile: true,
  });
  await cp(new URL('../extension/assets/', import.meta.url), dist, { recursive: true });
  for (const file of ['overview.html', 'overview.css']) {
    await cp(new URL(`../extension/src/overview/${file}`, import.meta.url), new URL(file, dist));
  }
  await cp(new URL('../extension/src/panel/panel.css', import.meta.url), new URL('panel.css', dist));
  await writeFile(new URL('manifest.json', dist), JSON.stringify(manifest, null, 2) + '\n');
  return metafile;
}

if (import.meta.main) await buildExtension();
