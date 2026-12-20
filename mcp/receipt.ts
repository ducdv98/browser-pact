export function redactRequestUrl(raw: string): string {
  let text = raw;
  try {
    const url = new URL(raw);
    const names = url.search.length > 1
      ? url.search.slice(1).split('&').filter(Boolean).map((pair) => `${pair.split('=')[0]}=…`)
      : [];
    text = `${url.origin}${url.pathname}${names.length ? `?${names.join('&')}` : ''}`;
    if (url.origin === 'null') text = raw.split(/[?#]/)[0];
  } catch {
    text = raw.split(/[?#]/)[0];
  }
  return Array.from(text).slice(0, 200).join('');
}

const TELEMETRY_SUFFIXES = [
  'google-analytics.com', 'googletagmanager.com', 'doubleclick.net', 'ingest.sentry.io', 'segment.io',
  'segment.com', 'mixpanel.com', 'amplitude.com', 'hotjar.com', 'hotjar.io', 'clarity.ms',
];

export function isTelemetryUrl(raw: string): boolean {
  let url: URL;
  try { url = new URL(raw); } catch { return false; }
  const host = url.hostname.toLowerCase();
  if (TELEMETRY_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`))) return true;
  if (/^browser-intake-[a-z0-9-]*datadoghq\.(com|eu)$/.test(host)) return true;
  if (host === 'play.google.com' && (url.pathname === '/log' || url.pathname.startsWith('/log/'))) return true;
  return url.pathname === '/g/collect';
}

export interface RequestRecord {
  method: string;
  url: string;
  type?: string;
  startedAt: number;
  status?: number;
  ms?: number;
  failure?: string;
}

export interface ReceiptRequest { method: string; url: string; status: number | string; ms?: number }

const SKIPPED_TYPES = new Set([
  'Image', 'Font', 'Stylesheet', 'Script', 'Media', 'Manifest', 'Ping', 'CSPViolationReport', 'EventSource', 'WebSocket',
  'TextTrack', 'Prefetch', 'SignedExchange', 'Preflight',
]);

export const MAX_RECEIPT_REQUESTS = 10;

export function summarizeRequests(records: RequestRecord[], { startedAt }: { startedAt: number }) {
  let telemetry = 0;
  const requests: ReceiptRequest[] = [];
  const ordered = records.filter((record) => record.startedAt >= startedAt).sort((a, b) => a.startedAt - b.startedAt);
  for (const record of ordered) {
    if (record.url.startsWith('data:')) continue;
    if (isTelemetryUrl(record.url)) { telemetry += 1; continue; }
    if (record.type && SKIPPED_TYPES.has(record.type)) continue;
    if (requests.length >= MAX_RECEIPT_REQUESTS) continue;
    const status = record.failure !== undefined ? `failed: ${record.failure}` : record.status ?? 'pending';
    requests.push({
      method: record.method, url: redactRequestUrl(record.url), status,
      ...(record.ms === undefined ? {} : { ms: record.ms }),
    });
  }
  return { requests, telemetry };
}
