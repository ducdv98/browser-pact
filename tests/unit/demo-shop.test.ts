import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

type Bug = 'SHOP-12' | 'SHOP-31' | 'SHOP-44' | 'SHOP-57';

async function shop(t: TestContext, options: { bugs?: Partial<Record<Bug, boolean>> | 'off'; formKeyTtlMin?: number } = {}) {
  const modulePath = '../../demo/shop/server.ts';
  const { startDemoShop, DEFAULT_PORT } = await import(modulePath);
  assert.equal(DEFAULT_PORT, 8790);
  const server: { url: string; close(): Promise<void> } = await startDemoShop({ port: 0, ...options });
  t.after(() => server.close());
  function client() {
    let cookie = '';
    return async (path: string, body?: object) => {
      const response = await fetch(new URL(path, server.url), {
        ...(body && { method: 'POST', body: JSON.stringify(body) }),
        headers: { cookie, 'content-type': 'application/json' },
      });
      const session = response.headers.getSetCookie()[0];
      if (session) cookie = session.split(';')[0];
      return response;
    };
  }
  const request = client();
  async function formKey() {
    const page = await request('/product/kettle').then((response) => response.text());
    const key = page.match(/name="formKey" value="([^"]+)"/)?.[1];
    assert.ok(key, 'The kettle product page should supply a form key');
    return key;
  }
  return {
    request, formKey, client,
    async add() { return request('/api/cart/add', { productId: 'kettle', formKey: await formKey() }); },
  };
}

test('the catalog links to the kettle and the cart is scoped to a session', async (t) => {
  const { request, add, client } = await shop(t);
  assert.match(await request('/').then((response) => response.text()), /href="\/product\/kettle"/);
  assert.equal((await add()).status, 200);
  assert.match(await request('/cart').then((response) => response.text()), /kettle/i);
  const anonymous = client();
  assert.match(await anonymous('/cart').then((response) => response.text()), /cart is empty/i);
});

test('SHOP-12 can expire a form key on demand and can be switched off', async (t) => {
  const { request, formKey } = await shop(t, { formKeyTtlMin: 10 });
  const key = await formKey();
  assert.ok((await request('/bugs', { expireFormKey: true })).ok);
  const stale = await request('/api/cart/add', { productId: 'kettle', formKey: key });
  assert.equal(stale.status, 500);
  assert.match(await stale.text(), /(?:expired|stale).*form key|form key.*(?:expired|stale)/i);
  assert.ok((await request('/bugs', { bugId: 'SHOP-12', enabled: false })).ok);
  assert.ok((await request('/api/cart/add', { productId: 'kettle', formKey: key })).ok);
});

test('SHOP-12 honours the configured form-key lifetime', async (t) => {
  const { request, formKey } = await shop(t, { formKeyTtlMin: 0 });
  const key = await formKey();
  assert.equal((await request('/api/cart/add', { productId: 'kettle', formKey: key })).status, 500);
});

test('SHOP-12 still returns the expired-key error after opening another product', async (t) => {
  const { request, formKey } = await shop(t, { formKeyTtlMin: 10 });
  const key = await formKey();
  const catalog = await request('/').then((response) => response.text());
  const other = [...catalog.matchAll(/href="(\/product\/[^"]+)"/g)].map((match) => match[1]).find((path) => path !== '/product/kettle');
  assert.ok(other);
  const otherPage = () => request(other).then((response) => response.text());
  assert.ok((await otherPage()).includes(`value="${key}"`), 'Opening a second product reuses a live key');
  assert.ok((await request('/bugs', { expireFormKey: true })).ok);
  assert.ok(!(await otherPage()).includes(`value="${key}"`), 'Opening a product after expiry issues a fresh key');
  const stale = await request('/api/cart/add', { productId: 'kettle', formKey: key });
  assert.equal(stale.status, 500);
  assert.equal((await stale.json()).code, 'EXPIRED_FORM_KEY');
});

test('SHOP-31 accumulates the discount when quantity changes and stops when disabled', async (t) => {
  const { request, add } = await shop(t);
  assert.ok((await add()).ok);
  assert.ok((await request('/api/cart/discount', { code: 'WELCOME10' })).ok);
  const change = (quantity: number) => request('/api/cart/quantity', { productId: 'kettle', quantity })
    .then(async (reply) => {
      assert.equal(reply.status, 200);
      return await reply.json() as { discountPercent: number };
    });
  assert.ok((await change(2)).discountPercent > 10);
  const repeated = (await change(3)).discountPercent;
  assert.ok(repeated > 10);
  assert.ok((await change(4)).discountPercent > repeated);
  assert.ok((await request('/bugs', { bugId: 'SHOP-31', enabled: false })).ok);
  assert.equal((await change(5)).discountPercent, 10);
});

test('SHOP-44 fails only zero-prefixed ZIP codes and turning all bugs off fixes it', async (t) => {
  const { request } = await shop(t);
  assert.equal((await request('/api/shipping', { zip: '01234' })).status, 500);
  assert.equal((await request('/api/shipping', { zip: '91234' })).status, 200);
  const fixed = await shop(t, { bugs: 'off' });
  assert.equal((await fixed.request('/api/shipping', { zip: '01234' })).status, 200);
  const controls = await fixed.request('/bugs').then((response) => response.text());
  for (const bug of ['SHOP-12', 'SHOP-31', 'SHOP-44', 'SHOP-57']) {
    assert.match(controls, new RegExp(`data-testid="${bug}"[^>]*aria-checked="false"`));
  }
});

test('SHOP-57 leaves the cart empty on the server and exposes a separate badge switch', async (t) => {
  const { request, add } = await shop(t);
  assert.ok((await add()).ok);
  const remove = await request('/api/cart/remove', { productId: 'kettle' });
  assert.equal(remove.status, 200);
  assert.equal((await remove.json() as { count: number }).count, 0);
  assert.match(await request('/cart').then((response) => response.text()), /cart is empty/i);
  assert.ok((await request('/bugs', { bugId: 'SHOP-57', enabled: false })).ok);
  assert.match(await request('/bugs').then((response) => response.text()), /data-testid="SHOP-57"[^>]*aria-checked="false"/);
});
