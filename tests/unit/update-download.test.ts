import assert from 'node:assert/strict';
import { test } from 'node:test';

type Kind = 'api' | 'bundle' | 'tarball';
type Download = (
  url: string, kind: Kind, options: { fetch: typeof fetch; timeoutMs?: number },
) => Promise<Buffer>;
const downloadModule = '../../broker/update-download.ts';
const load = async (): Promise<{ downloadReleaseAsset: Download }> => import(downloadModule);

const allowedHosts = ['api.github.com', 'github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com'];
const start = 'https://github.com/releases/asset';

test('allows only named HTTPS endpoints and reads the response into memory', async () => {
  const { downloadReleaseAsset } = await load();
  for (const host of allowedHosts) {
    const url = `https://${host}/asset`;
    const fetch: typeof globalThis.fetch = async (input, init) => {
      assert.equal(String(input), url);
      assert.equal(init?.redirect, 'manual');
      return new Response('fixture');
    };
    assert.deepEqual(await downloadReleaseAsset(url, 'tarball', { fetch }), Buffer.from('fixture'));
  }
});

const forbidden = [
  'http://github.com/asset', 'https://github.example/asset',
  'https://github.com.example/asset', 'https://github.com:444/asset',
  'https://github.com:443/asset', 'https://person:secret@github.com/asset',
];
for (const url of forbidden) {
  test(`refuses the disallowed release URL ${url} before a request`, async () => {
    const { downloadReleaseAsset } = await load();
    let requests = 0;
    const fetch: typeof globalThis.fetch = async () => {
      requests++;
      return new Response('unexpected');
    };
    await assert.rejects(downloadReleaseAsset(url, 'tarball', { fetch }));
    assert.equal(requests, 0);
  });

  test(`checks redirect location ${url} before following it`, async () => {
    const { downloadReleaseAsset } = await load();
    const requests: string[] = [];
    const fetch: typeof globalThis.fetch = async (input) => {
      requests.push(String(input));
      return new Response(null, { status: 302, headers: { Location: url } });
    };
    await assert.rejects(downloadReleaseAsset(start, 'tarball', { fetch }));
    assert.deepEqual(requests, [start]);
  });
}

test('follows five redirects and rejects a sixth without following it', async () => {
  const { downloadReleaseAsset } = await load();
  for (const redirects of [5, 6]) {
    let requests = 0;
    const fetch: typeof globalThis.fetch = async () => {
      const next = ++requests;
      return next <= redirects
        ? new Response(null, { status: 302, headers: { Location: `/asset-${next}` } })
        : new Response('done');
    };
    const result = downloadReleaseAsset(start, 'tarball', { fetch });
    if (redirects === 5) assert.deepEqual(await result, Buffer.from('done'));
    else await assert.rejects(result, /redirect/i);
    assert.equal(requests, 6);
  }
});

for (const [kind, limit] of [['api', 512 * 1024], ['bundle', 256 * 1024], ['tarball', 8 * 1024 * 1024]] as const) {
  test(`enforces the ${kind} body limit without relying on Content-Length`, async () => {
    const { downloadReleaseAsset } = await load();
    const fetch: typeof globalThis.fetch = async () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(limit));
        controller.enqueue(new Uint8Array(1));
        controller.close();
      },
    }));
    await assert.rejects(downloadReleaseAsset(start, kind, { fetch }), /size|limit|large/i);
  });
}

test('times out an unresponsive request', async () => {
  const { downloadReleaseAsset } = await load();
  const fetch: typeof globalThis.fetch = async (_input, init) => new Promise((_resolve, reject) => {
    const signal = init?.signal;
    assert.ok(signal);
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  // Keep the test process alive even if the production timeout is unref'ed.
  const keepAlive = setTimeout(() => {}, 500);
  try {
    await assert.rejects(downloadReleaseAsset(start, 'api', { fetch, timeoutMs: 25 }), /timeout|timed out/i);
  } finally {
    clearTimeout(keepAlive);
  }
});
