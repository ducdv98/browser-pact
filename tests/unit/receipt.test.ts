import assert from 'node:assert/strict';
import { test } from 'node:test';
// @ts-ignore Receipt helpers are added by a later ticket.
import { redactRequestUrl, isTelemetryUrl, summarizeRequests } from '../../mcp/receipt.ts';

test('keeps query names and removes credentials, fragments, and every query value', () => {
  assert.equal(
    redactRequestUrl('https://username:password@shop.example/cart?token=secret&tag=a&tag=b&empty=#private'),
    'https://shop.example/cart?token=…&tag=…&tag=…&empty=…',
  );
  assert.equal(redactRequestUrl('https://shop.example/?q=%E2%98%83'), 'https://shop.example/?q=…');
  assert.equal(Array.from(redactRequestUrl(`https://shop.example/${'x'.repeat(240)}`)).length, 200);
});

test('recognizes telemetry families, exact endpoints, and hostname boundaries', () => {
  for (const url of [
    'https://www.google-analytics.com/collect', 'https://www.googletagmanager.com/gtm.js',
    'https://stats.g.doubleclick.net/collect', 'https://o123.ingest.sentry.io/api/1/envelope/',
    'https://api.segment.io/v1/track', 'https://api.mixpanel.com/track',
    'https://api2.amplitude.com/2/httpapi', 'https://vars.hotjar.com/collect',
    'https://www.clarity.ms/collect', 'https://browser-intake-datadoghq.com/api/v2/rum',
    'https://play.google.com/log?format=json', 'https://metrics.shop.example/g/collect',
  ]) assert.equal(isTelemetryUrl(url), true, url);
  for (const url of [
    'https://google-analytics.com.shop.example/collect', 'https://notmixpanel.com/track',
    'https://play.google.com/store', 'https://sentry.io/settings',
    'https://shop.example/api/cart?q=google-analytics.com',
  ]) assert.equal(isTelemetryUrl(url), false, url);
});

test('filters subresources, counts telemetry, and caps receipts at ten oldest action requests', () => {
  const origin = 'https://shop.example';
  const result = summarizeRequests([
    { method: 'GET', url: `${origin}/before`, type: 'Fetch', startedAt: 4, status: 200, ms: 1 },
    { method: 'GET', url: 'data:text/plain,secret', type: 'Fetch', startedAt: 6 },
    ...['Image', 'Font', 'Stylesheet', 'Script', 'Media', 'Manifest', 'Ping', 'CSPViolationReport', 'EventSource', 'WebSocket']
      .map((type) => ({ method: 'GET', url: `${origin}/asset/${type}`, type, startedAt: 6 })),
    { method: 'POST', url: 'https://www.google-analytics.com/collect', type: 'Fetch', startedAt: 6 },
    { method: 'POST', url: `${origin}/failed`, type: 'XHR', startedAt: 7, failure: 'fixture failure', ms: 9 },
    { method: 'GET', url: `${origin}/pending`, type: 'Fetch', startedAt: 8 },
    ...Array.from({ length: 10 }, (_, i) => ({
      method: 'GET', url: `${origin}/api/${i}?token=secret`, type: 'Fetch', startedAt: 10 + i, status: 204, ms: 2,
    })).reverse(),
  ], { startedAt: 5 });
  assert.equal(result.telemetry, 1);
  assert.deepEqual(result.requests.map(({ url }: { url: string }) => url), [
    `${origin}/failed`, `${origin}/pending`,
    ...Array.from({ length: 8 }, (_, i) => `${origin}/api/${i}?token=…`),
  ]);
  assert.deepEqual(result.requests[0], { method: 'POST', url: `${origin}/failed`, status: 'failed: fixture failure', ms: 9 });
  assert.equal(result.requests[1].status, 'pending');
  assert.deepEqual(result.requests[2], { method: 'GET', url: `${origin}/api/0?token=…`, status: 204, ms: 2 });
});
