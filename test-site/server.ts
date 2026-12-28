import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { Server } from 'node:http';

const origins = {
  main: ['E2E_SITE_PORT', 8765],
  files: ['E2E_FILES_PORT', 8766],
  extra: ['E2E_EXTRA_PORT', 8767],
  extra2: ['E2E_EXTRA_PORT_2', 8768],
} as const;

const pageNames = [
  'index.html', 'cdp-scope.html', 'foreign-extension.html', 'local-file.html',
  'input.html', 'input-next.html', 'results.html', 'ambiguous.html', 'frame.html',
  'drag.html', 'files.html', 'popup.html', 'console.html', 'blocked-input.html',
  'render-blocked.html', 'waits.html',
  'control.html', 'notes.html', 'visuals.html', 'no-webgl.html', 'modal-fullscreen.html', 'small-viewport.html',
  'reply-size-table.html', 'reply-size-app.html', 'reply-size-console.html',
];

export const downloadText = 'This is the fixture receipt.\n';

const resources = new Map([
  ['/order-api', { headers: { 'Content-Type': 'application/json' }, body: '{"saved":true}', delayMs: 110 }],
  ['/wait-api', { headers: { 'Content-Type': 'application/json' }, body: '{"ready":true}', delayMs: 200 }],
  ['/reply-size-api', {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ orders: Array.from({ length: 250 }, (_, index) => ({
      order: `Order ${index + 1}`,
      status: 'Ready for dispatch',
      destination: 'North warehouse, loading bay 4',
      instructions: 'Keep the package upright and include the signed dispatch receipt.',
    })) }),
  }],
  ['/render-blocking.css', { headers: { 'Content-Type': 'text/css' }, body: 'button { color: darkgreen; }', delayMs: 1800 }],
  ['/fixture-pixel.svg', {
    headers: { 'Content-Type': 'image/svg+xml' },
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>',
  }],
  ['/download-fixture', {
    headers: { 'Content-Type': 'text/plain', 'Content-Disposition': 'attachment; filename="receipt.txt"' },
    body: downloadText,
  }],
]);

export type SiteUrls = Record<keyof typeof origins | 'localhost', string>;

function getPort(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const value = Number(env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 1 || value > 65_535) {
    throw new Error(`${name} must be a port from 1 to 65535`);
  }
  return value;
}

async function stopServers(servers: Server[]) {
  await Promise.all(servers.map((server) => new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  })));
}

export async function startTestSite(env = process.env) {
  const pages = new Map<string, Buffer>(await Promise.all(pageNames.map(async (name) => (
    [`/${name}`, await readFile(new URL(name, import.meta.url))] as const
  ))));
  const servers: Server[] = [];
  const ports = Object.fromEntries(Object.entries(origins).map(([origin, [name, fallback]]) => (
    [origin, getPort(env, name, fallback)]
  ))) as Record<keyof typeof origins, number>;

  async function listen(port: number, host: string) {
    const server = createServer((request, response) => {
      const path = request.url?.split('?')[0] ?? '';
      const page = pages.get(path === '/' ? '/index.html' : path);
      const resource = resources.get(path);
      if (page) {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page);
      } else if (path === '/echo') {
        const type = new URL(request.url!, 'http://fixture').searchParams.get('type');
        response.writeHead(200, type ? { 'Content-Type': type } : {});
        request.pipe(response);
      } else if (path === '/auth-challenge') {
        response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Input lab"' }).end('Authentication required');
      } else if (resource) {
        const send = () => response.writeHead(200, resource.headers).end(resource.body);
        const delayMs = Number(new URL(request.url!, 'http://fixture').searchParams.get('ms') ?? resource.delayMs);
        if (delayMs) {
          const timer = setTimeout(send, delayMs);
          response.once('close', () => clearTimeout(timer));
        } else {
          send();
        }
      } else {
        response.writeHead(404).end();
      }
    });
    servers.push(server);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, resolve);
    });
  }

  try {
    for (const port of Object.values(ports)) await listen(port, '127.0.0.1');
    try {
      await listen(ports.main, '::1');
    } catch (error) {
      if (!['EADDRNOTAVAIL', 'EAFNOSUPPORT'].includes((error as NodeJS.ErrnoException).code ?? '')) {
        throw error;
      }
    }
  } catch (error) {
    await stopServers(servers);
    throw error;
  }

  const urls: SiteUrls = {
    main: `http://127.0.0.1:${ports.main}`,
    localhost: `http://localhost:${ports.main}`,
    files: `http://127.0.0.1:${ports.files}`,
    extra: `http://127.0.0.1:${ports.extra}`,
    extra2: `http://127.0.0.1:${ports.extra2}`,
  };
  return { urls, stop: () => stopServers(servers) };
}

if (import.meta.main) {
  const site = await startTestSite();
  console.log(Object.values(site.urls).join('\n'));
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => void site.stop());
  }
}
