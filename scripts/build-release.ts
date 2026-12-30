import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateRawSync } from 'node:zlib';
import { build } from 'esbuild';
import type { Metafile } from 'esbuild';
import packageInfo from '../package.json' with { type: 'json' };
import { PRODUCT_NAME } from '../shared/identity.ts';
import { PROTOCOL_VERSION } from '../shared/protocol.ts';
import { VERSION } from '../shared/version.ts';
import { buildExtension } from './build-extension.ts';
import { NOTICES_FILE, licenceNotices } from './licence-notices.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const MIN_PROTOCOL = PROTOCOL_VERSION - 1;

export const releaseAssetName = (version: string) => `${PRODUCT_NAME}-${version}.tar.gz`;

function tarHeader(path: string, size: number) {
  const header = Buffer.alloc(512);
  const octal = (value: number, offset: number, length: number) => {
    header.write(value.toString(8).padStart(length - 1, '0'), offset, length - 1, 'ascii');
  };
  if (Buffer.byteLength(path) > 100) throw new Error(`Release path is too long: ${path}`);
  header.write(path, 0, 100);
  octal(0o644, 100, 8);
  octal(0, 108, 8);
  octal(0, 116, 8);
  octal(size, 124, 12);
  octal(0, 136, 12); // fixed mtime
  header.fill(0x20, 148, 156);
  header.write('0', 156);
  header.write('ustar\0', 257);
  header.write('00', 263);
  const sum = header.reduce((total, byte) => total + byte, 0);
  header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return header;
}

// The gzip header is written by hand so the bytes do not depend on the platform's zlib build.
function gzip(bytes: Buffer) {
  const header = Buffer.from([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 2, 255]);
  const trailer = Buffer.alloc(8);
  trailer.writeUInt32LE(crc32(bytes), 0);
  trailer.writeUInt32LE(bytes.length >>> 0, 4);
  return Buffer.concat([header, deflateRawSync(bytes, { level: 9 }), trailer]);
}

async function listFiles(directory: string, base = directory): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...await listFiles(path, base));
    else if (entry.isFile()) found.push(relative(base, path).split('\\').join('/'));
  }
  return found;
}

export async function buildRelease(options: { outputDir: string; tag: string }) {
  if (options.tag !== `v${VERSION}` || packageInfo.version !== VERSION) {
    throw new Error(`Tag ${options.tag} does not match release version ${VERSION}.`);
  }
  const files = new Map<string, Buffer>();
  const metafiles: Metafile[] = [];
  // A fresh folder, so that nothing left in dist by an earlier build gets into the release.
  for (const [folder, browser] of [['extension', 'chrome'], ['extension-firefox', 'firefox']] as const) {
    const built = await mkdtemp(join(tmpdir(), 'bp-extension-'));
    try {
      metafiles.push(await buildExtension(built, browser));
      for (const path of await listFiles(built)) files.set(`${folder}/${path}`, await readFile(join(built, path)));
    } finally {
      await rm(built, { recursive: true, force: true });
    }
  }
  const bundled = async (entry: string, path: string) => {
    const result = await build({
      absWorkingDir: root,
      entryPoints: [entry],
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node24',
      write: false,
      metafile: true,
      legalComments: 'none',
      banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
    });
    files.set(path, Buffer.from(result.outputFiles[0].contents));
    metafiles.push(result.metafile);
  };
  await bundled('broker/broker.ts', 'broker.mjs');
  await bundled('mcp/server.ts', 'mcp/server.mjs');
  await bundled('mcp/run-child.ts', 'mcp/run-worker.mjs');
  await bundled('broker/recover.ts', 'bin/recover.mjs');
  await bundled('firefox/session-holder.ts', 'firefox/session-holder.mjs');
  files.set('LICENSE', await readFile(join(root, 'LICENSE')));
  files.set(NOTICES_FILE, Buffer.from(await licenceNotices(root, metafiles)));
  files.set('mcp/run-child.sh', await readFile(join(root, 'mcp/run-child.sh')));
  files.set('mcp/recording-player.html', await readFile(join(root, 'mcp/recording-player.html')));

  const hashes: Record<string, string> = {};
  for (const path of [...files.keys()].sort()) hashes[path] = createHash('sha256').update(files.get(path)!).digest('hex');
  const manifest = {
    name: PRODUCT_NAME,
    version: VERSION,
    protocol: { min: MIN_PROTOCOL, max: PROTOCOL_VERSION },
    files: hashes,
  };
  files.set('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2) + '\n'));

  const blocks: Buffer[] = [];
  for (const path of [...files.keys()].sort()) {
    const bytes = files.get(path)!;
    blocks.push(tarHeader(path, bytes.length), bytes, Buffer.alloc((512 - (bytes.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  await mkdir(options.outputDir, { recursive: true });
  const tarballPath = join(options.outputDir, releaseAssetName(VERSION));
  await writeFile(tarballPath, gzip(Buffer.concat(blocks)));
  return { tarballPath, manifest };
}
