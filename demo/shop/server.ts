import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { text } from 'node:stream/consumers';

export const DEFAULT_PORT = 8790;

const host = '127.0.0.1';
const products = new Map([
  ['kettle', { name: 'Fernway Kettle', price: 4800, description: 'A stainless steel stovetop kettle with a stay-cool handle.' }],
  ['mugs', { name: 'Stoneware Mug Set', price: 3200, description: 'Two glazed stoneware mugs for coffee or tea.' }],
  ['board', { name: 'Maple Cutting Board', price: 3600, description: 'A solid maple prep board with a juice groove.' }],
]);
const bugDescriptions = {
  'SHOP-12': 'An expired form key leaves Add to cart disabled.',
  'SHOP-31': 'Changing the quantity increases the WELCOME10 discount.',
  'SHOP-44': 'Checkout hangs on ZIP codes starting with 0.',
  'SHOP-57': 'Removing an item leaves the cart badge unchanged.',
};
type Bug = keyof typeof bugDescriptions;
const bugIds = Object.keys(bugDescriptions) as Bug[];
const welcomeDiscount = 10;
const shippingCents = 595;

type ShopOptions = {
  port?: number;
  bugs?: Partial<Record<Bug, boolean>> | 'off';
  formKeyTtlMin?: number;
};

type Session = {
  cart: Map<string, number>;
  discountPercent: number;
  formKey?: { value: string; expiresAt: number };
  formKeys: Map<string, { expiresAt: number }>;
  shippingZip?: string;
  email?: string;
};

function money(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}

function escapeHtml(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

function cartSummary({ cart, discountPercent }: Session) {
  let count = 0;
  let subtotal = 0;
  for (const [id, quantity] of cart) {
    count += quantity;
    subtotal += products.get(id)!.price * quantity;
  }
  return { count, discountPercent, subtotal, total: Math.max(0, subtotal - Math.round(subtotal * discountPercent / 100)) };
}

function layout(title: string, content: string, session: Session, staleBadge: boolean) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title} | Fernway</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; background: #f8f6f0; color: #262b22; font: 1rem/1.55 system-ui, sans-serif; }
    header { background: #e5eadb; }
    nav, main { max-width: 56rem; margin: auto; padding: 1rem 1.5rem; }
    nav { display: flex; flex-wrap: wrap; align-items: center; gap: 1rem; }
    nav a:first-child { margin-right: auto; font: bold 1.6rem Georgia, serif; text-decoration: none; }
    a { color: #244b34; }
    h1, h2 { font-family: Georgia, serif; line-height: 1.15; }
    h1 { font-size: 2.4rem; }
    button, input { font: inherit; padding: .45rem .7rem; border: 1px solid #758073; border-radius: .3rem; }
    button { background: #244b34; color: white; cursor: pointer; }
    button:disabled { opacity: .6; cursor: default; }
    input { max-width: 100%; }
    form { margin-block: 1rem; }
    ul { padding: 0; list-style: none; }
    li { padding-block: .8rem; border-bottom: 1px solid #cbd0c4; }
    li h2 { margin: 0; }
    .quantity { width: 5rem; }
    .cart-line { display: flex; flex-wrap: wrap; align-items: center; gap: 1rem; }
    .cart-line form { margin: 0; }
  </style>
  <script src="/shop.js" defer></script>
</head>
<body>
  <header><nav aria-label="Shop">
    <a href="/">Fernway</a>
    <a href="/cart">Cart (<span data-testid="cart-badge" data-stale-badge="${staleBadge}">${cartSummary(session).count}</span>)</a>
    <a href="/sign-in">${session.email ? 'Account' : 'Sign in'}</a>
    <a href="/bugs">Bugs</a>
  </nav></header>
  <main><h1>${title}</h1>${content}</main>
</body>
</html>`;
}

function cartPage(session: Session) {
  const { subtotal, discountPercent, total } = cartSummary(session);
  if (session.cart.size === 0) return '<p>Your cart is empty. <a href="/">Browse the catalog</a>.</p>';

  const lines = [...session.cart].map(([id, quantity]) => {
    const product = products.get(id)!;
    return `<li class="cart-line">
      <a href="/product/${id}">${product.name}</a> <span>${money(product.price)} each</span>
      <label>Quantity <input class="quantity" data-testid="cart-quantity" data-product-id="${id}"
        type="number" min="1" max="99" required value="${quantity}"></label>
      <form data-remove>
        <input type="hidden" name="productId" value="${id}">
        <button data-testid="remove-item">Remove</button>
      </form>
    </li>`;
  }).join('');
  return `<div id="cart-items"><ul>${lines}</ul>
    <form id="discount">
      <label>Discount code <input name="code" data-testid="discount-code" required></label>
      <button data-testid="apply-discount">Apply discount</button>
    </form>
    <p id="cart-message" role="status"></p>
    <p>Subtotal <span id="subtotal">${money(subtotal)}</span><br>
      Discount <span data-testid="discount-percent">${discountPercent}%</span><br>
      Total <strong id="total">${money(total)}</strong></p>
    <a href="/checkout">Checkout</a></div>
    <p id="cart-empty" hidden>Your cart is empty. <a href="/">Browse the catalog</a>.</p>`;
}

function checkoutPage(session: Session) {
  if (!session.cart.size) return '<p>Your cart is empty. <a href="/">Browse the catalog</a>.</p>';

  const quoted = Boolean(session.shippingZip);
  return `<p>Cart total ${money(cartSummary(session).total)}</p>
    <form id="shipping">
      <label>Shipping ZIP <input name="zip" data-testid="shipping-zip" inputmode="numeric"
        autocomplete="shipping postal-code" maxlength="5" pattern="[0-9]{5}" required value="${session.shippingZip ?? ''}"></label>
      <button data-testid="calculate-shipping">Calculate shipping</button>
    </form>
    <p data-testid="shipping-status" role="status">${quoted ? 'Shipping ' + money(shippingCents) : ''}</p>
    <button id="place-order"${quoted ? '' : ' disabled'}>Place order</button>
    <p id="order-status" role="status"></p>`;
}

function bugsPage(bugs: Record<Bug, boolean>) {
  return `<ul>${bugIds.map((id) => `<li>
      <form action="/bugs" method="post">
        <input type="hidden" name="bugId" value="${id}">
        <button type="submit" role="switch" data-testid="${id}" aria-checked="${bugs[id]}"
          name="enabled" value="${!bugs[id]}">${id} ${bugs[id] ? 'On' : 'Off'}</button>
        ${bugDescriptions[id]}
      </form>
    </li>`).join('')}</ul>
    <form action="/bugs" method="post">
      <button name="allOff" value="true">Turn all bugs off</button>
    </form>
    <p>To try SHOP-12, leave a product page open in another tab before expiring its form key.</p>
    <form action="/bugs" method="post">
      <button name="expireFormKey" value="true" data-testid="expire-form-key">Expire form key now</button>
    </form>`;
}

const shopScript = `
const hook = (name) => document.querySelector('[data-testid="' + name + '"]');
const price = (cents) => '$' + (cents / 100).toFixed(2);
const badge = hook('cart-badge');
const badgeKey = 'fernway-cart-count';

function setBadge(count) {
  badge.textContent = count;
  sessionStorage.removeItem(badgeKey);
}

const cachedBadge = sessionStorage.getItem(badgeKey);
if (badge.dataset.staleBadge === 'true' && cachedBadge !== null) badge.textContent = cachedBadge;
else sessionStorage.removeItem(badgeKey);

async function post(path, body) {
  try {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return await response.json();
  } catch {
    return { error: 'Could not reach the demo shop. Try again.' };
  }
}

function onSubmit(form, submit) {
  form?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = form.querySelector('button');
    if (button.disabled) return;
    button.disabled = true;
    const inputs = Object.fromEntries(new FormData(form));
    let keepDisabled = false;
    try {
      keepDisabled = await submit(inputs);
    } finally {
      button.disabled = Boolean(keepDisabled);
    }
  });
}

onSubmit(document.querySelector('#add-product'), async (fields) => {
  const status = document.querySelector('#product-status');
  status.textContent = 'Adding to cart…';
  const result = await post('/api/cart/add', fields);
  status.textContent = result.error ?? 'Added to cart.';
  if (!result.error) setBadge(result.count);
  return result.code === 'EXPIRED_FORM_KEY';
});

function showCart(result) {
  const status = document.querySelector('#cart-message');
  status.textContent = result.error ?? '';
  if (result.error) return;
  hook('discount-percent').textContent = result.discountPercent + '%';
  document.querySelector('#subtotal').textContent = price(result.subtotal);
  document.querySelector('#total').textContent = price(result.total);
}

onSubmit(document.querySelector('#discount'), async (fields) => {
  showCart(await post('/api/cart/discount', fields));
});

for (const quantity of document.querySelectorAll('[data-testid="cart-quantity"]')) {
  quantity.addEventListener('change', async () => {
    if (!quantity.reportValidity()) {
      quantity.value = quantity.defaultValue;
      return;
    }
    quantity.disabled = true;
    try {
      const result = await post('/api/cart/quantity', {
        productId: quantity.dataset.productId, quantity: quantity.valueAsNumber,
      });
      if (result.error) quantity.value = quantity.defaultValue;
      else {
        quantity.defaultValue = quantity.value;
        setBadge(result.count);
      }
      showCart(result);
    } finally {
      quantity.disabled = false;
    }
  });
}

for (const form of document.querySelectorAll('[data-remove]')) {
  onSubmit(form, async (fields) => {
    const result = await post('/api/cart/remove', fields);
    showCart(result);
    if (result.error) return;
    if (result.keepBadge) sessionStorage.setItem(badgeKey, badge.textContent);
    else setBadge(result.count);
    form.closest('li').remove();
    if (result.count === 0) {
      document.querySelector('#cart-items').hidden = true;
      document.querySelector('#cart-empty').hidden = false;
    }
  });
}

const shipping = document.querySelector('#shipping');
const placeOrder = document.querySelector('#place-order');
shipping?.elements.zip.addEventListener('input', () => { placeOrder.disabled = true; });
onSubmit(shipping, async (fields) => {
  const status = hook('shipping-status');
  status.textContent = 'Calculating shipping…';
  placeOrder.disabled = true;
  const result = await post('/api/shipping', fields);
  if (result.code === 'SHIPPING_FAILED') return true;
  status.textContent = result.error ?? 'Shipping ' + price(result.shippingCents);
  placeOrder.disabled = Boolean(result.error) || shipping.elements.zip.value !== fields.zip;
});

placeOrder?.addEventListener('click', async () => {
  placeOrder.disabled = true;
  const result = await post('/api/checkout', { zip: shipping.elements.zip.value });
  document.querySelector('#order-status').textContent = result.error ?? 'Order placed.';
  if (result.error) placeOrder.disabled = false;
  else {
    setBadge(result.count);
    shipping.hidden = true;
    hook('shipping-status').hidden = true;
    placeOrder.hidden = true;
  }
});
`;

function json(res: ServerResponse, value: object, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(value));
}

function redirect(res: ServerResponse, path: string) {
  res.writeHead(303, { Location: path }).end();
}

async function readFields(req: IncomingMessage): Promise<Record<string, unknown>> {
  const body = await text(req);
  if (!req.headers['content-type']?.startsWith('application/json')) {
    return Object.fromEntries(new URLSearchParams(body));
  }
  const fields: unknown = JSON.parse(body);
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) throw new Error('Expected an object');
  return fields as Record<string, unknown>;
}

export async function startDemoShop(options: ShopOptions = {}) {
  const bugOptions = options.bugs ?? (process.env.DEMO_BUGS === 'off' ? 'off' : {});
  const bugs = Object.fromEntries(bugIds.map((id) => [id, bugOptions !== 'off' && (bugOptions[id] ?? true)])) as Record<Bug, boolean>;
  const ttlMin = options.formKeyTtlMin ?? Number(process.env.FORM_KEY_TTL_MIN ?? 30);
  if (!Number.isFinite(ttlMin) || ttlMin < 0) throw new Error('FORM_KEY_TTL_MIN must be a nonnegative number');

  const sessions = new Map<string, Session>();
  function getSession(req: IncomingMessage, res: ServerResponse): Session {
    const id = req.headers.cookie?.split(/;\s*/).find((cookie) => cookie.startsWith('fernway='))?.slice('fernway='.length);
    const existing = id && sessions.get(id);
    if (existing) return existing;
    const newId = randomUUID();
    const session: Session = { cart: new Map(), discountPercent: 0, formKeys: new Map() };
    sessions.set(newId, session);
    res.setHeader('Set-Cookie', `fernway=${newId}; Path=/; HttpOnly; SameSite=Lax`);
    return session;
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const path = req.url?.split('?')[0] ?? '/';
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'GET' && path === '/shop.js') {
      return res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }).end(shopScript);
    }
    if (req.method === 'GET' && path === '/favicon.ico') return res.writeHead(204).end();

    if (req.method === 'GET') {
      const session = getSession(req, res);
      const page = (title: string, content: string) =>
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(layout(title, content, session, bugs['SHOP-57']));

      if (path === '/') {
        return page('Home &amp; Kitchen', `<ul>${[...products].map(([id, product]) =>
          `<li><h2><a href="/product/${id}">${product.name}</a></h2>
            <p>${product.description} ${money(product.price)}</p></li>`).join('')}</ul>`);
      }
      if (path.startsWith('/product/')) {
        const id = path.slice('/product/'.length);
        const product = products.get(id);
        if (product) {
          const now = Date.now();
          if (!session.formKey || session.formKey.expiresAt <= now) {
            session.formKey = { value: randomUUID(), expiresAt: now + ttlMin * 60_000 };
            session.formKeys.set(session.formKey.value, session.formKey);
          }
          return page(product.name, `<p>${product.description}</p><p>${money(product.price)}</p>
            <form id="add-product">
              <input type="hidden" name="productId" value="${id}">
              <input type="hidden" name="formKey" value="${session.formKey.value}">
              <button data-testid="add-to-cart">Add to cart</button>
            </form>
            <p id="product-status" role="status"></p>`);
        }
      }
      if (path === '/cart') return page('Cart', cartPage(session));
      if (path === '/checkout') return page('Checkout', checkoutPage(session));
      if (path === '/bugs') return page('Demo bugs', bugsPage(bugs));
      if (path === '/sign-in') {
        return session.email
          ? page('Account', `<p>Signed in as ${escapeHtml(session.email)}.</p>
              <form action="/sign-out" method="post"><button>Sign out</button></form>`)
          : page('Sign in', `<form action="/sign-in" method="post">
              <label>Demo email <input name="email" type="email" autocomplete="email" required></label>
              <button>Sign in</button>
            </form>`);
      }
      return res.writeHead(404).end('Page not found');
    }

    if (req.method !== 'POST') return res.writeHead(405, { Allow: 'GET, POST' }).end();
    let fields: Record<string, unknown>;
    try {
      fields = await readFields(req);
    } catch {
      return json(res, { error: 'Invalid request body.' }, 400);
    }
    const session = getSession(req, res);
    const invalid = (error: string) => json(res, { error }, 400);

    if (path === '/bugs') {
      if (fields.expireFormKey === true || fields.expireFormKey === 'true') {
        if (session.formKey) session.formKey.expiresAt = 0;
      } else if (fields.allOff === true || fields.allOff === 'true') {
        for (const id of bugIds) bugs[id] = false;
      } else {
        const { bugId, enabled } = fields;
        if (!bugIds.includes(bugId as Bug) || ![true, false, 'true', 'false'].includes(enabled as boolean | string)) {
          return invalid('Select a bug and a switch state.');
        }
        bugs[bugId as Bug] = enabled === true || enabled === 'true';
      }
      if (!bugs['SHOP-31']) {
        for (const entry of sessions.values()) {
          if (entry.discountPercent > 0) entry.discountPercent = welcomeDiscount;
        }
      }
      return req.headers['content-type']?.startsWith('application/json') ? json(res, { bugs }) : redirect(res, '/bugs');
    }

    if (path === '/sign-in') {
      const email = typeof fields.email === 'string' ? fields.email.trim() : '';
      if (!/^[^\s@]+@[^\s@]+$/.test(email) || email.length > 254) return invalid('Enter a demo email.');
      session.email = email;
      return redirect(res, '/sign-in');
    }
    if (path === '/sign-out') {
      delete session.email;
      return redirect(res, '/sign-in');
    }

    if (path === '/api/shipping') {
      delete session.shippingZip;
      const { zip } = fields;
      if (typeof zip !== 'string' || !/^\d{5}$/.test(zip)) return invalid('Enter a five-digit ZIP code.');
      if (bugs['SHOP-44'] && zip.startsWith('0')) {
        return json(res, { error: 'The shipping calculation failed.', code: 'SHIPPING_FAILED' }, 500);
      }
      session.shippingZip = zip;
      return json(res, { shippingCents });
    }
    if (path === '/api/checkout') {
      if (!session.cart.size) return invalid('Your cart is empty.');
      if (!session.shippingZip || fields.zip !== session.shippingZip) return invalid('Calculate shipping first.');
      session.cart.clear();
      session.discountPercent = 0;
      delete session.shippingZip;
      return json(res, { count: 0 });
    }
    if (path === '/api/cart/discount') {
      if (typeof fields.code !== 'string' || fields.code.trim().toUpperCase() !== 'WELCOME10') {
        return invalid('Enter a valid discount code.');
      }
      session.discountPercent = welcomeDiscount;
      return json(res, cartSummary(session));
    }

    const { productId } = fields;
    if (!['/api/cart/add', '/api/cart/quantity', '/api/cart/remove'].includes(path)) {
      return json(res, { error: 'Page not found.' }, 404);
    }
    if (typeof productId !== 'string' || !products.has(productId)) return invalid('Unknown product.');
    const oldQuantity = session.cart.get(productId) ?? 0;
    if (path === '/api/cart/add') {
      const key = typeof fields.formKey === 'string' ? session.formKeys.get(fields.formKey) : undefined;
      if (!key) return invalid('Reload the product page for a new form key.');
      if (bugs['SHOP-12'] && key.expiresAt <= Date.now()) {
        return json(res, { error: 'The form key has expired. Reload the product page.', code: 'EXPIRED_FORM_KEY' }, 500);
      }
      if (key !== session.formKey) return invalid('Reload the product page for a new form key.');
      if (oldQuantity >= 99) return invalid('The cart already has the maximum quantity.');
      session.cart.set(productId, oldQuantity + 1);
    } else if (path === '/api/cart/quantity') {
      const { quantity } = fields;
      if (!oldQuantity || typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
        return invalid('Choose a quantity from 1 to 99 for an item in your cart.');
      }
      session.cart.set(productId, quantity);
      if (quantity !== oldQuantity && session.discountPercent && bugs['SHOP-31']) {
        session.discountPercent += welcomeDiscount;
      }
    } else {
      session.cart.delete(productId);
    }
    return json(res, { ...cartSummary(session), keepBadge: path === '/api/cart/remove' && bugs['SHOP-57'] });
  }

  const server = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (res.headersSent) res.destroy();
      else json(res, { error: 'The demo shop could not complete this request.' }, 500);
    });
  });
  const listening = once(server, 'listening');
  server.listen(options.port ?? DEFAULT_PORT, host);
  await listening;
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP address for the demo shop');
  return {
    url: `http://${host}:${address.port}`,
    close: () => new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
      server.closeAllConnections();
    }),
  };
}

if (import.meta.main) {
  const shop = await startDemoShop();
  console.log(`Fernway demo shop is running at ${shop.url}`);
}
