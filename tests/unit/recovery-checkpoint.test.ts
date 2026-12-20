import assert from 'node:assert/strict';
import { test } from 'node:test';
// @ts-ignore The checkpoint model is added by a later ticket.
import { readCheckpoint, savedUrl, serializeCheckpoint } from '../../extension/src/background/checkpoint-model.ts';
import { maskUrl } from '../../shared/credential-mask.ts';
import { savedSpace } from './g3-fixtures.ts';

const space = savedSpace();
const checkpoint = { version: 1, epoch: 'browser-epoch', nextSpaceId: 4, spaces: [space] };

test('saved URLs allow web pages and blank and mask credentials using the shared rules', () => {
  const url = 'https://person:password@shop.example/cart?token=private&color=red#/payment?api_key=hidden';
  assert.equal(savedUrl(url), maskUrl(url));
  assert.equal(savedUrl('http://shop.example/cart'), 'http://shop.example/cart');
  for (const forbidden of ['about:blank', 'about:srcdoc', 'data:text/html,test', 'blob:https://shop.example/id',
    'file:///tmp/page', 'chrome://settings/', 'javascript:void(0)', 'https://', undefined]) {
    assert.equal(savedUrl(forbidden), 'about:blank');
  }
});

test('serialization keeps checkpoint metadata and strips titles and page data at each level', () => {
  const url = 'https://shop.example/cart?password=hidden';
  const model = serializeCheckpoint({
    ...checkpoint, recordings: ['recording'], reports: ['report'],
    spaces: [{ ...space, cookies: ['cookie'], screenshot: 'image', network: ['request'],
      tabs: [{ ...space.tabs[0], url, title: 'Private page title', storage: { secret: 'page data' } }] }],
  });
  assert.deepEqual(model, {
    ...checkpoint, spaces: [{ ...space, tabs: [{ ...space.tabs[0], url: maskUrl(url) }] }],
  });
  assert.deepEqual(readCheckpoint(JSON.parse(JSON.stringify(model))), model);
});

test('reading a damaged checkpoint drops only malformed entries', () => {
  const dormant = { ...space, id: 3, windowId: null, dormantSince: 2_000 };
  assert.deepEqual(readCheckpoint({
    ...checkpoint,
    spaces: [{ ...space, tabs: [null, { ...space.tabs[0], tabId: 12, managed: 'yes' }, ...space.tabs,
      { ...space.tabs[0], tabId: 13, url: 'file:///tmp/private' }] },
    { ...space, id: 2, windowId: 'window' }, dormant],
  }), { ...checkpoint, spaces: [space, dormant] });
  assert.equal(readCheckpoint({ ...checkpoint, version: 99 }), null);
});
