export type DownloadKind = 'api' | 'bundle' | 'tarball';

export const DOWNLOAD_LIMITS: Record<DownloadKind, number> = {
  api: 512 * 1024,
  bundle: 256 * 1024,
  tarball: 8 * 1024 * 1024,
};
const MAX_REDIRECTS = 5;
const REQUEST_TIMEOUT_MS = 30_000;
const ALLOWED_HOSTS = new Set([
  'api.github.com', 'github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com',
]);
// Nothing about the Person or the machine leaves in a request.
export const REQUEST_HEADERS = { 'User-Agent': 'browser-pact-updater', Accept: 'application/vnd.github+json' };

function checkUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`Refused release URL ${value}`);
  }
  if (url.protocol !== 'https:' || !ALLOWED_HOSTS.has(url.hostname) || url.port !== '' ||
      url.username !== '' || url.password !== '' || /:\d*(?:\/|$)/.test(value.slice(8).split('/')[0])) {
    throw new Error(`Refused release URL ${url.origin}`);
  }
  return url;
}

async function readLimited(response: Response, limit: number) {
  const chunks: Uint8Array[] = [];
  let total = 0;
  if (response.body) {
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      total += chunk.length;
      if (total > limit) throw new Error(`The download is larger than the ${limit} byte size limit.`);
      chunks.push(chunk);
    }
  }
  return Buffer.concat(chunks);
}

export async function downloadReleaseAsset(
  start: string,
  kind: DownloadKind,
  options: { fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<Buffer> {
  const request = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  let url = checkUrl(start);
  for (let redirects = 0; ; redirects += 1) {
    const signal = AbortSignal.timeout(timeoutMs);
    const timedOut = new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(new Error('The request timed out.')), { once: true });
    });
    timedOut.catch(() => {});
    const attempt = async () => {
      const response = await request(url.href, { redirect: 'manual', headers: REQUEST_HEADERS, signal });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        await response.body?.cancel();
        if (!location) throw new Error('A redirect had no location.');
        return /^[a-z][a-z0-9+.-]*:/i.test(location) ? location : new URL(location, url).href;
      }
      if (!response.ok) throw new Error(`The release server answered ${response.status}.`);
      return readLimited(response, DOWNLOAD_LIMITS[kind]);
    };
    const result = await Promise.race([attempt(), timedOut]);
    if (typeof result !== 'string') return result;
    if (redirects >= MAX_REDIRECTS) throw new Error('Too many redirects.');
    url = checkUrl(result);
  }
}
