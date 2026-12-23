import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const siteFolder = fileURLToPath(new URL('../../site/', import.meta.url));
const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.mp4': 'video/mp4', '.vtt': 'text/vtt',
};

/** Serves the product site as GitHub Pages does: below a project path, and with parts of a file for the video. */
export async function serveSite(folder = siteFolder) {
  const base = '/browser-pact/';
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url!, 'http://localhost');
    const name = pathname === base ? 'index.html' : pathname.slice(base.length);
    if (!pathname.startsWith(base) || !/^[\w-]+\.\w+$/.test(name)) return res.writeHead(404).end();
    let bytes: Buffer;
    try {
      bytes = await readFile(join(folder, name));
    } catch {
      return res.writeHead(404).end();
    }
    res.setHeader('Content-Type', types[extname(name)] ?? 'application/octet-stream');
    res.setHeader('Accept-Ranges', 'bytes');
    const [, from, to] = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '') ?? [];
    if (!from || Number(from) >= bytes.length) return res.end(bytes);
    const last = Math.min(to ? Number(to) : Infinity, bytes.length - 1);
    res.writeHead(206, { 'Content-Range': `bytes ${from}-${last}/${bytes.length}` }).end(bytes.subarray(Number(from), last + 1));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}${base}`,
    close: () => { server.close(); server.closeAllConnections(); },
  };
}
