import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';

export const DEFAULT_PORT = 8791;
const host = '127.0.0.1';

const paths = {
  overview: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  customers: '<path d="M16 21v-2a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v2m14-17a4 4 0 0 1 0 8m4 9v-2a4 4 0 0 0-3-3.9"/><circle cx="9.5" cy="8" r="4"/>',
  invoices: '<path d="M6 3h8l4 4v14H6zM14 3v5h4M9 12h6m-6 4h6"/>',
  search: '<circle cx="10.8" cy="10.8" r="5.8"/><path d="m15 15 4 4"/>',
  arrow: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
  back: '<path d="M20 12H5m6-6-6 6 6 6"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  trend: '<path d="m3 17 6-6 4 4 7-8m-5 0h5v5"/>',
  wallet: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M3 9h18m-5 5h2"/>',
  calendar: '<rect x="4" y="6" width="16" height="15" rx="2"/><path d="M8 3v6m8-6v6M4 11h16"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  eye: '<path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12Z"/><circle cx="12" cy="12" r="2.5"/>',
  send: '<path d="m21 3-7 18-4-7-7-4 18-7ZM10 14l5-5"/>',
} as const;
type Icon = keyof typeof paths;
const icon = (name: Icon) => `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
const mark = `<span class="mark"><svg viewBox="0 0 32 32" width="25" height="25" fill="none" aria-hidden="true">
  <path fill="#deefbd" d="M24.5 6.3c-6.3.2-11 2.9-11.9 8.1 5 .5 10.7-1.6 11.9-8.1ZM7 10.8c-.4 5.4 2.1 9.3 6.8 9.9.6-4.7-2.5-8.1-6.8-9.9Zm15.7 5.3c-4.9-.3-8.7 1.5-9.4 5.9 4.6.4 8.3-1.9 9.4-5.9Z"/>
  <path stroke="#deefbd" stroke-width="1.4" stroke-linecap="round" d="M11.4 25.8c1.9-6.8 3-10.2 7.8-14.1"/>
</svg></span>`;

const customers = [
  { id: 'morrowvale', name: 'Morrowvale Labs', initials: 'ML', color: 'mint', contact: 'Iona Venn', email: 'iona.venn@example.com', status: 'Active', plan: 'Growth' },
  { id: 'ashmarsh', name: 'Ashmarsh Studio', initials: 'AS', color: 'lilac', contact: 'Len Dacre', email: 'len.dacre@example.com', status: 'Active', plan: 'Scale' },
  { id: 'wrenloft', name: 'Wrenloft Systems', initials: 'WS', color: 'sand', contact: 'Mira Pell', email: 'mira.pell@example.com', status: 'Trial', plan: 'Growth' },
  { id: 'tidemark', name: 'Tidemark Fieldworks', initials: 'TF', color: 'sky', contact: 'Sela Fenn', email: 'sela.fenn@example.com', status: 'Active', plan: 'Scale' },
  { id: 'brackenfold', name: 'Brackenfold Research', initials: 'BR', color: 'rose', contact: 'Oren Lark', email: 'oren.lark@example.com', status: 'Past due', plan: 'Growth' },
] as const;
type Customer = (typeof customers)[number];
interface Invoice {
  number: string;
  customerId: Customer['id'];
  date: string;
  amount: number;
  status: 'Paid' | 'Sent' | 'Past due';
}
const history: readonly Invoice[] = [
  { number: 'FW-1048', customerId: 'tidemark', date: 'Nov 24, 2026', amount: 288000, status: 'Sent' },
  { number: 'FW-1047', customerId: 'morrowvale', date: 'Nov 2, 2026', amount: 48000, status: 'Paid' },
  { number: 'FW-1046', customerId: 'brackenfold', date: 'Oct 28, 2026', amount: 96000, status: 'Past due' },
  { number: 'FW-1043', customerId: 'morrowvale', date: 'Oct 2, 2026', amount: 48000, status: 'Paid' },
];

const seatPrice = 4800;
const onboardingPrice = 24000;
const defaultSeats = 10;
const discount = { code: 'GROWTH10', percent: 10 };
const issueDate = 'Dec 1, 2026';
const terms = [
  { days: '15', date: 'Dec 16, 2026' },
  { days: '30', date: 'Dec 31, 2026' },
  { days: '45', date: 'Jan 15, 2027' },
] as const;
const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const money = (cents: number) => dollars.format(cents / 100);
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
const customerPath = ({ id }: Customer) => `/customers/${id}`;
const avatar = ({ initials, color }: Customer) => `<span class="avatar ${color}" aria-hidden="true">${initials}</span>`;
const pill = (status: Customer['status'] | Invoice['status']) =>
  `<span class="pill ${status.toLowerCase().replace(' ', '-')}"><i></i>${status}</span>`;
const button = (href: string, label: string, image: Icon, kind = 'primary') =>
  `<a class="button ${kind}" href="${href}">${icon(image)}${label}</a>`;

const pages = { overview: 'Overview', customers: 'Customers', invoices: 'Invoices' } as const;
type Section = keyof typeof pages;
const links: Record<Section, string> = { overview: '/', customers: '/customers', invoices: '/invoices' };

function layout(section: Section, content: string, title: string = pages[section], query = '') {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)} · Fernway Billing</title><link rel="stylesheet" href="/app.css"></head>
<body>
<aside class="sidebar">
  <a class="brand" href="/">${mark}<span><strong>Fernway</strong><small>Billing</small></span></a>
  <nav aria-label="Workspace">${(Object.keys(pages) as Section[]).map((id) => `
    <a href="${links[id]}"${id === section ? ' aria-current="true"' : ''}>${icon(id)}${pages[id]}</a>`).join('')}</nav>
  <div class="workspace"><span class="workspace-icon">${icon('wallet')}</span><span><strong>Billing workspace</strong><small>USD · United States</small></span></div>
</aside>
<div class="shell">
  <header class="topbar">
    <div class="crumb">${icon(section)}<a href="${links[section]}">${pages[section]}</a>${title === pages[section] ? '' : `${icon('chevron')}<span>${escapeHtml(title)}</span>`}</div>
    <form class="search" action="/customers" role="search">${icon('search')}<input aria-label="Search customers" name="q" type="search" placeholder="Search customers" value="${escapeHtml(query)}"></form>
    <span class="profile" title="Nessa Quill · Billing operations" aria-label="Nessa Quill">NQ</span>
  </header>
  <main>${content}</main>
</div></body></html>`;
}

function heading(title: string, detail: string, action = '') {
  return `<div class="heading"><div><h1>${title}</h1><p>${detail}</p></div>${action}</div>`;
}

function metric(label: string, value: string, image: Icon, detail: string) {
  return `<article class="metric panel"><div class="metric-label"><span class="tile-icon">${icon(image)}</span>${label}</div>
    <strong>${value}</strong><div class="metric-detail">${detail}</div></article>`;
}

function overview(invoices: readonly Invoice[]) {
  const open = invoices.filter(({ status }) => status !== 'Paid');
  return `${heading('Billing overview', 'Track revenue, invoices, and customer accounts.', `<span class="period">${icon('calendar')} December 2026</span>`)}
<section class="metrics" aria-label="Billing metrics">
  ${metric('Recurring revenue', '$48,260', 'trend', '<span class="positive">↑ 12.4%</span> vs. last month')}
  ${metric('Outstanding invoices', money(open.reduce((total, invoice) => total + invoice.amount, 0)), 'invoices', `${open.length} invoices awaiting payment`)}
  ${metric('Active customers', String(customers.filter(({ status }) => status === 'Active').length), 'customers', `Across ${customers.length} customer accounts`)}
</section>
<section class="panel revenue" aria-labelledby="revenue-heading">
  <div class="panel-heading"><div><h2 id="revenue-heading">Revenue trend</h2><p>Monthly recurring revenue</p></div><span class="legend"><i></i> Revenue</span></div>
  <svg class="chart" viewBox="0 0 740 121" role="img" aria-label="Monthly recurring revenue rises from about 30 thousand dollars in July to 48 thousand dollars in December">
    <defs><linearGradient id="revenue-fill" x2="0" y2="1"><stop stop-color="#91caa5" stop-opacity=".48"/><stop offset="1" stop-color="#e5f3e9" stop-opacity=".28"/></linearGradient></defs>
    <path d="M47 12H723M47 39H723M47 66H723M47 93H723" stroke="#e3ebe5" stroke-dasharray="3 4"/>
    <path d="M53 80C102 80 137 73 183 66S267 49 313 53 393 53 443 42 523 41 573 29 664 24 709 18V93H53Z" fill="url(#revenue-fill)"/>
    <path d="M53 80C102 80 137 73 183 66S267 49 313 53 393 53 443 42 523 41 573 29 664 24 709 18" stroke="#35785a" stroke-width="2.6" stroke-linecap="round" fill="none"/>
    ${[[53, 80], [183, 66], [313, 53], [443, 42], [573, 29], [709, 18]].map(([x, y]) =>
      `<circle cx="${x}" cy="${y}" r="3.5" fill="#fff" stroke="#35785a" stroke-width="2"/>`).join('')}
    <g fill="#53645c" font-size="11">
      <text x="2" y="16">$50k</text><text x="2" y="43">$42k</text><text x="2" y="70">$34k</text><text x="2" y="97">$26k</text>
      <g text-anchor="middle"><text x="53" y="114">Jul</text><text x="183" y="114">Aug</text><text x="313" y="114">Sep</text>
      <text x="443" y="114">Oct</text><text x="573" y="114">Nov</text><text x="709" y="114">Dec</text></g>
    </g>
  </svg>
</section>`;
}

function customerList(query: string) {
  const match = query.toLowerCase();
  const filtered = customers.filter(({ name, contact, email }) =>
    [name, contact, email].some((value) => value.toLowerCase().includes(match)));
  return `${heading('Customers', 'Manage billing contacts and customer accounts.', `<span class="period">${filtered.length} ${filtered.length === 1 ? 'account' : 'accounts'}</span>`)}
<section class="panel table-panel">
  <table aria-label="Customer accounts">
    <thead><tr><th scope="col">Company</th><th scope="col">Billing contact</th><th scope="col">Plan</th><th scope="col">Status</th></tr></thead>
    <tbody>${filtered.map((customer) => `<tr>
      <th scope="row"><a class="company" href="${customerPath(customer)}">${avatar(customer)}<strong>${customer.name}</strong></a></th>
      <td><strong>${customer.contact}</strong><small>${customer.email}</small></td><td>${customer.plan}</td><td>${pill(customer.status)}</td>
    </tr>`).join('') || '<tr><td colspan="4" class="empty">No customers match your search.</td></tr>'}</tbody>
  </table>
</section>`;
}

function invoiceTable(invoices: readonly Invoice[], showCustomer = false) {
  return `<table aria-label="Invoices"><thead><tr><th scope="col">Invoice</th>${showCustomer ? '<th scope="col">Customer</th>' : ''}
    <th scope="col">Issued</th><th scope="col">Status</th><th scope="col" class="numeric">Amount</th></tr></thead>
  <tbody>${invoices.map((invoice) => `<tr><th scope="row"><strong>${invoice.number}</strong></th>
    ${showCustomer ? `<td>${customers.find(({ id }) => id === invoice.customerId)!.name}</td>` : ''}
    <td>${invoice.date}</td><td>${pill(invoice.status)}</td><td class="numeric"><strong>${money(invoice.amount)}</strong></td></tr>`).join('')
    || '<tr><td colspan="4" class="empty">No invoices for this customer yet.</td></tr>'}</tbody></table>`;
}

function customerPage(customer: Customer, invoices: readonly Invoice[]) {
  return `<div class="heading customer-heading">
  <div class="company">${avatar(customer)}<div><h1>${customer.name}</h1><div class="customer-meta">${pill(customer.status)}<span>${customer.plan} plan</span></div></div></div>
  ${button(`${customerPath(customer)}/invoices/new`, 'New invoice', 'plus')}
</div>
<div class="customer-grid">
  <section class="panel detail"><h2>Billing contact</h2>
    <dl><dt>Name</dt><dd>${customer.contact}</dd><dt>Email</dt><dd>${customer.email}</dd></dl>
  </section>
  <section class="panel detail"><h2>Account details</h2>
    <dl><dt>Billing cycle</dt><dd>Monthly</dd><dt>Currency</dt><dd>USD · US Dollar</dd></dl>
  </section>
</div>
<section class="panel table-panel history"><div class="panel-heading"><h2>Billing history</h2></div>
  ${invoiceTable(invoices.filter(({ customerId }) => customerId === customer.id))}
</section>`;
}

function invoiceEditor(customer: Customer) {
  const subtotal = defaultSeats * seatPrice + onboardingPrice;
  return `<section id="editor">
${heading('New invoice', `Bill ${customer.name} for workspace access and services.`, pillDraft)}
<form id="invoice" action="${customerPath(customer)}/invoices" method="post" class="editor-grid"
  data-seat-price="${seatPrice}" data-onboarding-price="${onboardingPrice}" data-code="${discount.code}" data-percent="${discount.percent}">
  <input type="hidden" name="draft" value="${randomUUID()}">
  <div class="panel editing">
    <div class="panel-heading"><h2>Line items</h2><span class="muted">USD</span></div>
    <table aria-label="Line items"><thead><tr><th scope="col">Item</th><th scope="col">Qty</th><th scope="col" class="numeric">Rate</th><th scope="col" class="numeric">Amount</th></tr></thead>
      <tbody>
        <tr><th scope="row"><strong>Workspace seats</strong><small>Monthly subscription</small></th>
          <td><input class="seats" aria-label="Seat quantity" name="seats" type="number" min="1" max="999" required value="${defaultSeats}"></td>
          <td class="numeric">${money(seatPrice)}</td><td class="numeric" id="seat-amount">${money(defaultSeats * seatPrice)}</td></tr>
        <tr><th scope="row"><strong>Onboarding</strong><small>One-time setup</small></th><td>1</td>
          <td class="numeric">${money(onboardingPrice)}</td><td class="numeric">${money(onboardingPrice)}</td></tr>
      </tbody>
    </table>
    <div class="invoice-fields">
      <label>Payment terms<select name="terms">
        ${terms.map(({ days, date }) => `<option value="${days}" data-date="${date}">Net ${days}</option>`).join('')}
      </select>${icon('down')}</label>
      <label>PO number<input name="reference" placeholder="Optional" maxlength="40"></label>
      <div class="discount"><label for="discount">Discount code</label><div>
        <input id="discount" placeholder="Enter code" maxlength="24" autocomplete="off"><button class="button secondary" type="button" id="apply">Apply</button>
        <input type="hidden" name="code">
      </div></div>
    </div>
  </div>
  <aside class="panel summary" aria-labelledby="summary-heading">
    <div class="panel-heading"><h2 id="summary-heading">Invoice summary</h2>${icon('invoices')}</div>
    <div class="recipient company">${avatar(customer)}<div><strong>${customer.name}</strong><small>${customer.email}</small></div></div>
    <dl class="totals"><div><dt>Subtotal</dt><dd id="subtotal">${money(subtotal)}</dd></div>
      <div id="discount-row" hidden><dt id="discount-label"></dt><dd id="discount-amount"></dd></div>
      <div><dt>Due date</dt><dd id="due-date">${terms[0].date}</dd></div>
      <div class="grand-total"><dt>Total due</dt><dd id="total">${money(subtotal)}</dd></div>
    </dl>
    <button class="button primary wide" id="open-preview" type="submit">${icon('eye')} Preview invoice</button>
    <p class="feedback" id="discount-feedback" role="status" hidden></p>
  </aside>
</form>
</section>
<section id="preview" hidden>
${heading('Review invoice', 'Confirm the billing details before sending.', '<button class="button secondary" id="edit" type="button">' + icon('back') + ' Edit invoice</button>')}
<div class="editor-grid">
  <article class="panel document" aria-label="Invoice preview">
    <div class="document-heading"><div class="company">${mark}<div><h2>Fernway Billing</h2><small>billing@fernway.example.com</small></div></div>
      <div class="document-id"><strong>Invoice</strong><small id="document-number">Draft</small></div></div>
    <div class="document-meta">
      <div><span>Billed to</span><strong>${customer.name}</strong><small>${customer.email}</small></div>
      <div><span>Issued</span><strong>${issueDate}</strong><small id="preview-reference"></small></div>
      <div><span>Due date</span><strong id="preview-date"></strong></div>
    </div>
    <table aria-label="Invoice preview line items"><thead><tr><th scope="col">Item</th><th scope="col">Qty</th><th scope="col" class="numeric">Amount</th></tr></thead>
      <tbody><tr><th scope="row">Workspace seats</th><td id="preview-seats"></td><td class="numeric" id="preview-seat-amount"></td></tr>
        <tr><th scope="row">Onboarding</th><td>1</td><td class="numeric">${money(onboardingPrice)}</td></tr>
        <tr id="preview-discount" hidden><th scope="row" id="preview-discount-label"></th><td></td><td class="numeric" id="preview-discount-amount"></td></tr>
      </tbody></table>
    <div class="document-total"><span>Total due</span><strong id="preview-total"></strong></div>
  </article>
  <aside class="panel delivery" aria-labelledby="delivery-heading">
    <div class="tile-icon" id="delivery-icon">${icon('send')}</div>
    <h2 id="delivery-heading">Ready to send</h2>
    <p id="delivery-message">The invoice is addressed to <strong>${customer.contact}</strong> at <strong>${customer.email}</strong>.</p>
    <button class="button primary wide" id="send" type="button">${icon('send')} Send invoice</button>
    <a class="button secondary wide" id="view-invoices" href="/invoices" hidden>View invoices ${icon('arrow')}</a>
    <p id="send-error" class="feedback error" role="alert" hidden></p>
  </aside>
</div>
</section>
<script src="/app.js" defer></script>`;
}
const pillDraft = '<span class="pill draft"><i></i>Draft</span>';

const appScript = `
const get = (id) => document.getElementById(id);
const form = get('invoice');
const { seatPrice, onboardingPrice, code, percent } = form.dataset;
const { seats, terms, reference, code: appliedCode } = form.elements;
const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const money = (cents) => currency.format(cents / 100);
const show = (id, text) => { get(id).textContent = text; };

function update() {
  const seatAmount = (seats.validity.valid ? seats.valueAsNumber : 0) * Number(seatPrice);
  const subtotal = seatAmount + Number(onboardingPrice);
  const discounted = appliedCode.value === code;
  const savings = discounted ? Math.round(subtotal * Number(percent) / 100) : 0;
  const date = terms.selectedOptions[0].dataset.date;

  show('seat-amount', money(seatAmount));
  show('subtotal', money(subtotal));
  show('due-date', date);
  show('total', money(subtotal - savings));
  get('discount-row').hidden = get('preview-discount').hidden = !discounted;
  show('discount-label', 'Discount (' + percent + '%)');
  show('discount-amount', '−' + money(savings));
  show('preview-date', date);
  show('preview-seats', seats.value);
  show('preview-seat-amount', money(seatAmount));
  show('preview-reference', reference.value.trim());
  show('preview-discount-label', 'Discount · ' + code);
  show('preview-discount-amount', '−' + money(savings));
  show('preview-total', money(subtotal - savings));
}

const discountInput = get('discount');
const feedback = get('discount-feedback');
function applyDiscount() {
  const valid = discountInput.value.trim().toUpperCase() === code;
  appliedCode.value = valid ? code : '';
  feedback.hidden = false;
  feedback.classList.toggle('error', !valid);
  show('discount-feedback', valid ? code + ' applied' : 'Enter a valid discount code.');
  update();
}

form.addEventListener('input', update);
get('apply').addEventListener('click', applyDiscount);
discountInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') { event.preventDefault(); applyDiscount(); }
});

form.addEventListener('submit', (event) => {
  event.preventDefault();
  update();
  const moveFocus = form.contains(document.activeElement);
  get('editor').hidden = true;
  get('preview').hidden = false;
  if (moveFocus) get('edit').focus({ preventScroll: true });
});
get('edit').addEventListener('click', () => {
  get('preview').hidden = true;
  get('editor').hidden = false;
  get('open-preview').focus({ preventScroll: true });
});

const send = get('send');
send.addEventListener('click', async () => {
  send.disabled = get('edit').disabled = true;
  get('send-error').hidden = true;
  try {
    const response = await fetch(form.action, { method: 'POST', body: new URLSearchParams(new FormData(form)) });
    const invoice = await response.json();
    if (!response.ok) throw new Error(invoice.error);
    show('document-number', invoice.number + ' · Sent');
    show('delivery-heading', 'Invoice sent');
    show('delivery-message', invoice.number + ' was sent to ' + invoice.email + '.');
    get('delivery-icon').innerHTML = '${icon('check')}';
    const moveFocus = send === document.activeElement;
    get('edit').hidden = send.hidden = true;
    get('view-invoices').hidden = false;
    if (moveFocus) get('view-invoices').focus({ preventScroll: true });
  } catch (error) {
    show('send-error', error.message || 'Could not send the invoice. Try again.');
    get('send-error').hidden = false;
    send.disabled = get('edit').disabled = false;
  }
});
`;

const styles = `
:root {
  color-scheme: light;
  --canvas: #f6f8f5;
  --white: #fff;
  --ink: #202f28;
  --muted: #54645c;
  --line: #dfe7df;
  --wash: #f3f7f3;
  --forest: #1d513e;
  --green: #2b6950;
  font: 13px/1.45 system-ui, sans-serif;
  color: var(--ink);
  background: var(--canvas);
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
body { margin: 0; }
a { color: inherit; text-decoration: none; }
button, input, select { font: inherit; color: inherit; }
a, button, input, select { outline-offset: 3px; }
:focus-visible { outline: 2px solid var(--green); }
button { cursor: pointer; }
button:disabled { opacity: .65; cursor: wait; }
h1, h2, p, dl, dd { margin: 0; }
h1 { font-size: 28px; line-height: 1.16; letter-spacing: -.045em; font-weight: 730; }
h2 { font-size: 15px; line-height: 1.3; letter-spacing: -.018em; font-weight: 700; }
strong { font-weight: 650; }
small { display: block; font-size: 11px; color: var(--muted); }
svg { flex: none; display: block; }
.muted { color: var(--muted); }
.sidebar {
  position: fixed; inset: 0 auto 0 0; width: 174px; background: #edf3ed; border-right: 1px solid #dce5dc;
  display: flex; flex-direction: column; padding: 18px 12px 16px;
}
.brand { display: flex; gap: 10px; align-items: center; margin: 0 4px 25px; }
.brand strong { display: block; font-size: 17px; letter-spacing: -.05em; line-height: 1.2; }
.brand small { margin-top: 2px; }
.mark { display: grid; place-items: center; width: 35px; height: 35px; flex: none; border-radius: 10px; background: var(--forest); }
nav { display: grid; gap: 4px; }
nav a { display: flex; align-items: center; gap: 10px; border-radius: 7px; padding: 9px 10px; font-weight: 580; color: #465c50; }
nav a:hover { background: #e3ede4; }
nav a[aria-current] { color: #174b35; background: #dceade; box-shadow: inset 0 0 0 1px #d3e4d6; font-weight: 690; }
.workspace { display: flex; align-items: center; gap: 8px; margin-top: auto; padding: 10px 2px 0; border-top: 1px solid #d9e3da; }
.workspace strong { display: block; font-size: 11px; }
.workspace-icon { display: grid; width: 27px; height: 27px; place-items: center; border-radius: 7px; background: #dfeade; color: var(--green); }
.workspace-icon svg { width: 15px; height: 15px; }
.shell { margin-left: 174px; }
.topbar { min-height: 56px; display: flex; gap: 14px; align-items: center; padding: 0 22px; background: var(--white); border-bottom: 1px solid var(--line); }
.crumb { display: flex; align-items: center; gap: 7px; flex: 1; color: var(--muted); }
.crumb span { font-weight: 650; color: var(--ink); }
.crumb a:hover { text-decoration: underline; }
.crumb svg { width: 14px; height: 14px; }
.search { position: relative; width: 184px; }
.search svg { position: absolute; left: 9px; top: 7px; pointer-events: none; color: var(--muted); }
.search input { width: 100%; height: 31px; padding: 0 9px 0 32px; background: var(--wash); }
.profile { display: grid; place-items: center; width: 32px; height: 32px; border-radius: 50%; background: #e8e5f3; color: #4f456d; font-weight: 730; font-size: 11px; }
main { max-width: 1180px; margin: 0 auto; padding: 20px 22px 24px; }
.heading { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 16px; }
.heading p { margin-top: 4px; color: var(--muted); }
.period { display: inline-flex; align-items: center; gap: 7px; padding: 6px 10px; border: 1px solid var(--line); border-radius: 7px; background: #fff; color: var(--muted); font-weight: 600; white-space: nowrap; }
.period svg { width: 15px; height: 15px; }
.panel { background: var(--white); border: 1px solid var(--line); border-radius: 11px; box-shadow: 0 1px 2px #153a2210; min-width: 0; }
.panel-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 13px 14px; }
.panel-heading p { margin-top: 2px; font-size: 12px; color: var(--muted); }
.metrics { display: grid; grid-template-columns: repeat(3, minmax(0,1fr)); gap: 12px; margin-bottom: 13px; }
.metric { padding: 10px 14px; }
.metric:first-child { background: linear-gradient(120deg,#e7f2e3,#f2f7ec); border-color: #d6e6d6; }
.metric-label { display: flex; align-items: center; gap: 8px; color: #40554a; font-weight: 620; }
.tile-icon { display: grid; place-items: center; width: 27px; height: 27px; border-radius: 7px; background: #e6f1e8; color: var(--green); }
.tile-icon svg { width: 15px; height: 15px; }
.metric:first-child .tile-icon { background: #dcebdc; }
.metric .tile-icon { width: 24px; height: 24px; }
.metric > strong { display: block; margin-top: 5px; font-size: 25px; letter-spacing: -.045em; line-height: 1.1; font-variant-numeric: tabular-nums; }
.metric-detail { margin-top: 5px; font-size: 11px; color: var(--muted); }
.positive { color: #246244; font-weight: 700; margin-right: 3px; }
.revenue .panel-heading { padding: 11px 14px 5px; }
.legend { display: flex; align-items: center; gap: 6px; font-size: 11px; font-weight: 600; color: var(--muted); }
.legend i { height: 7px; width: 7px; border-radius: 50%; background: #4f906b; }
.chart { width: calc(100% - 28px); height: 121px; margin: 0 14px 9px; }
.table-panel { overflow: hidden; }
table { width: 100%; border-spacing: 0; text-align: left; }
th { font-weight: inherit; }
thead { background: var(--wash); color: #4a5e52; font-size: 11px; font-weight: 650; }
thead th { border-bottom: 1px solid var(--line); padding: 7px 14px; white-space: nowrap; }
tbody :is(th, td) { border-bottom: 1px solid #e9eee9; padding: 7px 14px; }
tbody tr:last-child > * { border-bottom: 0; }
tbody td { color: #41564a; font-size: 12px; }
tbody strong { color: var(--ink); }
tbody small { margin-top: 1px; }
.numeric { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.empty { padding: 20px 14px; }
.company { display: flex; align-items: center; gap: 9px; }
a.company:hover strong { color: var(--green); text-decoration: underline; text-underline-offset: 3px; }
.avatar { display: grid; place-items: center; flex: none; width: 32px; height: 32px; border-radius: 8px; font-size: 10px; font-weight: 760; letter-spacing: .01em; }
.mint { background: #dceee1; color: #28614a; }
.lilac { background: #ebe4f8; color: #654b85; }
.sand { background: #f5ecd5; color: #77591d; }
.sky { background: #deedf6; color: #305a78; }
.rose { background: #f6e4e7; color: #854756; }
.pill { display: inline-flex; align-items: center; gap: 5px; padding: 3px 8px; border-radius: 20px; font-size: 10px; line-height: 1.4; font-weight: 710; white-space: nowrap; }
.pill i { width: 5px; height: 5px; border-radius: 50%; background: currentColor; }
.active, .paid { color: #266248; background: #e2f1e7; }
.trial, .sent { color: #315e79; background: #e5eff7; }
.past-due { color: #8a591f; background: #faedd9; }
.draft { color: #525e55; background: #e8eee8; }
.button { min-height: 33px; display: inline-flex; justify-content: center; align-items: center; gap: 7px; padding: 6px 11px; border: 1px solid transparent; border-radius: 7px; font-weight: 660; white-space: nowrap; }
.button svg { width: 15px; height: 15px; }
.primary { background: var(--forest); color: #fff; box-shadow: 0 1px 2px #193f2822; }
.primary:hover { background: var(--green); }
.secondary { background: #fff; border-color: #d7e2d8; color: #355444; }
.secondary:hover { background: var(--wash); }
.wide { width: 100%; }
.customer-heading .avatar { width: 48px; height: 48px; font-size: 15px; border-radius: 12px; }
.customer-heading .company { gap: 12px; }
.customer-meta { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--muted); margin-top: 4px; }
.customer-grid { display: grid; grid-template-columns: 1.2fr 1fr; gap: 12px; margin-bottom: 12px; }
.detail { padding: 13px 14px; }
.detail dl { display: grid; grid-template-columns: max-content 1fr; gap: 6px 16px; margin-top: 8px; }
.detail dt { color: var(--muted); }
.detail dd { font-weight: 620; }
.history tbody :is(th, td) { padding-top: 9px; padding-bottom: 9px; }
.editor-grid { display: grid; grid-template-columns: minmax(0,1fr) 245px; align-items: start; gap: 13px; }
.editing table td { padding-top: 8px; padding-bottom: 8px; }
.editing :is(th, td):nth-child(2) { padding-left: 6px; padding-right: 6px; }
.editing :is(th, td):nth-child(3) { padding-left: 6px; padding-right: 6px; }
input, select { border: 1px solid #d7e2d8; height: 32px; border-radius: 6px; background: #fff; padding: 0 8px; width: 100%; }
input::placeholder { color: #596960; opacity: 1; }
.seats { width: 60px; font-variant-numeric: tabular-nums; }
.invoice-fields { display: grid; grid-template-columns: 1fr 1fr; gap: 10px 12px; padding: 11px 14px 13px; border-top: 1px solid var(--line); }
.invoice-fields label { position: relative; display: block; font-size: 11px; font-weight: 650; }
.invoice-fields label > :is(input, select) { margin-top: 4px; font-weight: 500; font-size: 12px; }
.invoice-fields label svg { position: absolute; right: 8px; bottom: 8px; width: 14px; height: 14px; pointer-events: none; }
select { appearance: none; padding-right: 25px; }
.discount { grid-column: 1 / -1; }
.discount > div { display: flex; gap: 6px; margin-top: 4px; max-width: 245px; }
.discount input { font-size: 12px; }
.discount .button { min-height: 32px; }
.summary { padding: 0 13px 13px; }
.summary .panel-heading { padding: 13px 0 10px; }
.summary .panel-heading svg { color: var(--green); }
.recipient { padding: 8px; border-radius: 7px; border: 1px solid #e2eae2; background: var(--wash); }
.recipient .avatar { width: 27px; height: 27px; }
.totals { margin: 9px 0 10px; font-size: 12px; }
.totals > div { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 4px 0; }
.totals dt { color: var(--muted); }
.totals dd { font-weight: 630; font-variant-numeric: tabular-nums; }
.totals #discount-row { color: #226145; }
.totals .grand-total { border-top: 1px solid var(--line); margin-top: 6px; padding-top: 7px; }
.grand-total dt { color: var(--ink); font-weight: 680; }
.grand-total dd { font-size: 20px; letter-spacing: -.04em; }
.feedback { color: #276146; font-size: 11px; margin-top: 7px; }
.error { color: #a2363e; }
.document { overflow: hidden; }
.document-heading, .document-meta { display: flex; justify-content: space-between; gap: 12px; padding: 12px 14px; }
.document-heading { background: #f0f5ef; border-bottom: 1px solid var(--line); }
.document-heading .mark { width: 31px; height: 31px; border-radius: 8px; }
.document-heading .mark svg { width: 22px; height: 22px; }
.document-id { text-align: right; }
.document-meta strong { display: block; font-size: 12px; }
.document-meta span { display: block; color: var(--muted); font-size: 11px; margin-bottom: 2px; }
.document table tbody :is(th, td) { padding-top: 5px; padding-bottom: 5px; font-size: 12px; }
.document table tbody th { font-weight: 620; }
.document-total { display: flex; align-items: baseline; justify-content: flex-end; gap: 14px; padding: 8px 14px; border-top: 1px solid var(--line); }
.document-total span { font-weight: 650; }
.document-total strong { font-size: 19px; color: var(--forest); font-variant-numeric: tabular-nums; }
.delivery { padding: 14px; }
.delivery .tile-icon { margin-bottom: 9px; }
.delivery p { margin: 5px 0 13px; color: var(--muted); }
.delivery .feedback { margin: 8px 0 0; color: #a2363e; }
@media (max-width: 760px) {
  .sidebar { position: static; width: auto; flex-direction: row; align-items: center; gap: 16px; padding: 9px 12px; border-right: 0; }
  .brand { margin: 0; }
  nav { display: flex; flex-wrap: wrap; }
  .workspace { display: none; }
  .shell { margin: 0; }
  .editor-grid { grid-template-columns: minmax(0,1fr) 220px; }
}
@media (max-width: 580px) {
  .sidebar { flex-wrap: wrap; gap: 7px; }
  .topbar, main { padding-left: 12px; padding-right: 12px; }
  .topbar { gap: 8px; }
  .search { width: 138px; }
  .heading { align-items: flex-start; }
  .metrics, .editor-grid, .customer-grid { grid-template-columns: minmax(0, 1fr); }
  .table-panel { overflow-x: auto; }
}
`;

async function readInvoice(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 4096) return null;
    chunks.push(chunk);
  }
  const fields = new URLSearchParams(Buffer.concat(chunks).toString());
  const draft = fields.get('draft') ?? '';
  const seats = Number(fields.get('seats'));
  const payment = terms.find(({ days }) => days === fields.get('terms'));
  const code = fields.get('code') ?? '';
  const reference = fields.get('reference') ?? '';
  if (!/^[a-f0-9-]{36}$/.test(draft) || !Number.isInteger(seats) || seats < 1 || seats > 999 || !payment
    || (code && code !== discount.code) || reference.length > 40) return null;
  const subtotal = seats * seatPrice + onboardingPrice;
  return { draft, seats, due: payment.date, code, reference, amount: subtotal - (code ? Math.round(subtotal * discount.percent / 100) : 0) };
}

export async function startDemoApp({ port = DEFAULT_PORT } = {}) {
  const sent = new Map<string, Invoice & NonNullable<Awaited<ReturnType<typeof readInvoice>>>>();
  const invoices = (): Invoice[] => [...Array.from(sent.values()).reverse(), ...history];
  const json = (res: ServerResponse, status: number, value: object) =>
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(value));

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const { pathname, searchParams } = new URL(req.url ?? '/', `http://${host}`);
    const [, section, customerId, resource, action, extra] = pathname.split('/');
    const customer = customers.find(({ id }) => id === customerId);
    res.setHeader('Cache-Control', 'no-store');

    if (req.method === 'GET') {
      const page = (area: Section, html: string, title?: string, query?: string) =>
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(layout(area, html, title, query));
      if (pathname === '/favicon.ico') return res.writeHead(204).end();
      if (pathname === '/app.css') return res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' }).end(styles);
      if (pathname === '/app.js') return res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }).end(appScript);
      if (pathname === '/') return page('overview', overview(invoices()));
      if (pathname === '/customers') {
        const query = searchParams.get('q')?.trim().slice(0, 100) ?? '';
        return page('customers', customerList(query), undefined, query);
      }
      if (pathname === '/invoices') {
        return page('invoices', `${heading('Invoices', 'Track the status of customer invoices.')}
          <section class="panel table-panel">${invoiceTable(invoices(), true)}</section>`);
      }
      if (section === 'customers' && customer && !extra) {
        if (!resource && !action) return page('customers', customerPage(customer, invoices()), customer.name);
        if (resource === 'invoices' && action === 'new') return page('invoices', invoiceEditor(customer), 'New invoice');
      }
      return res.writeHead(404).end('Page not found');
    }

    if (req.method === 'POST' && section === 'customers' && customer && resource === 'invoices' && !action && !extra) {
      const details = await readInvoice(req);
      if (!details) return json(res, 400, { error: 'Check the invoice details and try again.' });
      const existing = sent.get(details.draft);
      if (existing && existing.customerId !== customer.id) return json(res, 409, { error: 'Open a new invoice and try again.' });
      const invoice = existing ?? {
        ...details, number: `FW-${1049 + sent.size}`, customerId: customer.id, date: issueDate, status: 'Sent' as const,
      };
      sent.set(details.draft, invoice);
      return json(res, existing ? 200 : 201, { number: invoice.number, email: customer.email });
    }
    return res.writeHead(405, { Allow: 'GET, POST' }).end();
  }

  const server = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (res.headersSent) res.destroy();
      else json(res, 500, { error: 'Fernway Billing could not complete this request.' });
    });
  });
  const listening = once(server, 'listening');
  server.listen(port, host);
  await listening;
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP address for Fernway Billing');
  return {
    url: `http://${host}:${address.port}`,
    close: () => new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
      server.closeAllConnections();
    }),
  };
}

if (import.meta.main) {
  const app = await startDemoApp();
  console.log(`Fernway Billing is running at ${app.url}`);
}
