import { Worker } from 'node:worker_threads';

export const MAX_UNPACKED_BYTES = 32 * 1024 * 1024;
const BLOCK = 512;
// Headers and padding add a little to the content limit.
const MAX_TAR_BYTES = MAX_UNPACKED_BYTES + 4 * 1024 * 1024;

export interface TarEntry {
  path: string;
  type: 'file' | 'directory';
  bytes?: Buffer;
}

const inflateSource = `
const { parentPort, workerData } = require('node:worker_threads');
const { gunzipSync } = require('node:zlib');
try {
  const bytes = gunzipSync(workerData.gzip, { maxOutputLength: workerData.limit });
  parentPort.postMessage({ bytes });
} catch (error) {
  parentPort.postMessage({ error: error.code === 'ERR_BUFFER_TOO_LARGE'
    ? 'The archive is larger than the size limit.' : String(error.message) });
}
`;

// Inflate runs in a worker so a hostile archive cannot stall the Broker's event loop.
function inflate(gzip: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(inflateSource, { eval: true, workerData: { gzip, limit: MAX_TAR_BYTES } });
    worker.once('message', (message: { bytes?: Uint8Array; error?: string }) => {
      if (message.bytes) resolve(Buffer.from(message.bytes));
      else reject(new Error(message.error ?? 'Could not read the archive.'));
      void worker.terminate();
    });
    worker.once('error', reject);
  });
}

function field(header: Buffer, start: number, length: number) {
  const end = header.indexOf(0, start);
  return header.toString('utf8', start, end >= 0 && end < start + length ? end : start + length);
}

function safePath(path: string) {
  const parts = path.replace(/\/$/, '').split('/');
  if (path === '' || path.startsWith('/') || parts.some((part) => part === '' || part === '.' || part === '..')
    || path.includes('\\') || path.includes('\0')) {
    throw new Error(`Unsafe path in archive: ${JSON.stringify(path)}`);
  }
}

export async function readTar(gzip: Buffer): Promise<TarEntry[]> {
  const tar = await inflate(gzip);
  const entries: TarEntry[] = [];
  let total = 0;
  let offset = 0;
  while (offset + BLOCK <= tar.length) {
    const header = tar.subarray(offset, offset + BLOCK);
    if (header.every((byte) => byte === 0)) return entries;
    let sum = 0;
    for (let index = 0; index < BLOCK; index += 1) sum += index >= 148 && index < 156 ? 0x20 : header[index];
    if (sum !== Number.parseInt(field(header, 148, 8).trim() || 'x', 8)) throw new Error('Bad tar header checksum.');
    const prefix = field(header, 345, 155);
    const name = field(header, 0, 100);
    const path = prefix ? `${prefix}/${name}` : name;
    const flag = String.fromCharCode(header[156] || 0x30);
    const size = Number.parseInt(field(header, 124, 12).trim() || '0', 8);
    if (!Number.isSafeInteger(size) || size < 0) throw new Error('Bad tar entry size.');
    safePath(path);
    offset += BLOCK;
    if (flag === '5') {
      entries.push({ path, type: 'directory' });
      continue;
    }
    if (flag !== '0') throw new Error(`Archive entry ${path} is not a plain file or directory.`);
    total += size;
    if (total > MAX_UNPACKED_BYTES) throw new Error('The archive is larger than the size limit.');
    if (offset + size > tar.length) throw new Error('Truncated tar archive.');
    entries.push({ path, type: 'file', bytes: Buffer.from(tar.subarray(offset, offset + size)) });
    offset += Math.ceil(size / BLOCK) * BLOCK;
  }
  throw new Error('Truncated tar archive.');
}
