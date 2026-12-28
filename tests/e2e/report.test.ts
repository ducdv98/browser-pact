// Demo shop hooks: expire-form-key, add-to-cart, cart-quantity, discount-code, apply-discount,
// discount-percent, shipping-zip, calculate-shipping, shipping-status, remove-item and cart-badge.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, readFile, readdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { expectToolError, waitFor } from './g1-tools.ts';
import { pngSize, textBlock } from './g2-tools.ts';
import { hook, textAt } from './g3-tools.ts';
import { demoShop, navigate, openG4Page, requestByPath, stateFolder, waitForRequest } from './g4-tools.ts';
import { withHarness } from './harness.ts';

test('exports a masked repro bundle with the four demo shop bugs backed by captured requests', { timeout: 120_000 }, async () => {
  await withHarness({}, async (harness) => demoShop(harness, async (url) => {
    const tab = await openG4Page(harness, 'Shop bugs', `${url}/product/kettle`);
    const { report, page } = tab;
    const click = (name: string) => tab.action('click', { target: hook(name) });
    const fill = (name: string, text: string) => tab.action('type', { target: hook(name), text, clear: true });
    await report.start('Shop checkout regressions', {
      bugId: 'SHOP-12', environment: 'Demo shop', preconditions: ['Open the kettle product page'],
      expected: 'The item is added to the cart', actual: 'Add to cart fails with an expired key',
    });

    await report.step('Expire the form key', { how: 'Expire the current key on the bugs page.' });
    // The /bugs control expires this session's key without reloading the product form.
    assert.equal(await page.evaluate(`fetch('/bugs', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expireFormKey: true }),
    }).then(response => response.ok)`), true);
    await report.step('SHOP-12: Add with a stale key', { expect: 'The item should be added.' });
    await click('add-to-cart');
    await waitFor(() => page.evaluate(`document.querySelector('${hook('add-to-cart')}').disabled`), Boolean, 'The stale form disables Add to cart');
    await waitForRequest(tab, '/api/cart/add', 500);
    const stale = await report.step('SHOP-31: Change the discounted quantity');
    await report.note({ requestId: requestByPath(stale.closedStep, '/api/cart/add', 500), purpose: 'Adds the kettle to the cart' });

    await tab.action('navigate', { reload: true });
    await click('add-to-cart');
    await navigate(tab, `${url}/cart`);
    await fill('discount-code', 'WELCOME10');
    await click('apply-discount');
    await waitFor(() => textAt(page, hook('discount-percent')), (text) => text === '10%', 'Apply WELCOME10');
    await fill('cart-quantity', '2');
    await tab.action('press', { keys: 'Tab' });
    await waitFor(() => textAt(page, hook('discount-percent')), (text) => Number.parseInt(text ?? '', 10) > 10, 'The discount grows after a quantity change');
    await waitForRequest(tab, '/api/cart/quantity', 200);
    const discount = await report.step('SHOP-44: Quote shipping for a zero-prefixed ZIP');
    await report.note({ requestId: requestByPath(discount.closedStep, '/api/cart/quantity', 200), purpose: 'Updates the cart quantity',
      fields: [{ name: 'discount', expected: '10%', actual: 'More than 10%' }] });

    await navigate(tab, `${url}/checkout`);
    await fill('shipping-zip', '01234');
    await click('calculate-shipping');
    await waitFor(() => textAt(page, hook('shipping-status')), (text) => /Calculating shipping/.test(text ?? ''), 'Checkout displays Calculating shipping');
    await waitForRequest(tab, '/api/shipping', 500);
    const shipping = await report.step('SHOP-57: Remove the kettle');
    await report.note({ requestId: requestByPath(shipping.closedStep, '/api/shipping', 500), purpose: 'Calculates shipping' });
    assert.match(await textAt(page, hook('shipping-status')) ?? '', /Calculating shipping/);

    await navigate(tab, `${url}/cart`);
    const badge = await textAt(page, hook('cart-badge'));
    assert.ok(badge && Number.parseInt(badge, 10) > 0);
    await click('remove-item');
    await waitForRequest(tab, '/api/cart/remove', 200);
    const removal = await report.step('Check that credentials are masked');
    assert.equal(await textAt(page, hook('cart-badge')), badge);
    await report.note({ requestId: requestByPath(removal.closedStep, '/api/cart/remove', 200), purpose: 'Removes the last kettle' });
    await report.note({ note: 'The badge still shows the previous quantity.' });

    await page.evaluate(`(async () => {
      document.cookie = 'session=report-cookie-fixture';
      await fetch('/api/shipping?token=report-url-fixture', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer report-header-fixture' },
        body: JSON.stringify({ zip: '01234', token: 'report-body-fixture' })
      });
    })()`);
    const masking = await report.step('Review the evidence');
    await report.note({ requestId: requestByPath(masking.closedStep, '/api/shipping', 500), purpose: 'Check the replay is shareable' });
    await report.update({ attempts: { reproduced: 1, total: 1 }, hypothesis: 'The badge is cached.' });
    const draft = await report.get();
    const evidence = join(harness.directory, 'evidence');
    await mkdir(evidence);
    const exported = textBlock(await tab.reply('report', { action: 'export', dir: evidence }));
    assert.equal(exported, JSON.stringify({ dir: await realpath(evidence) }));

    const markdown = await readFile(join(evidence, 'report.md'), 'utf8');
    const json = await readFile(join(evidence, 'report.json'), 'utf8');
    assert.equal(json, JSON.stringify(JSON.parse(json), null, 2) + '\n');
    const paths = ['/api/cart/add', '/api/cart/quantity', '/api/shipping', '/api/cart/remove'];
    for (const output of [draft.markdown, markdown]) {
      assert.match(output, /\*\*Reproduced 1\/1\*\*/);
      assert.match(output, /Likely cause \(hypothesis\)[\s\S]*The badge is cached\./);
      const keyRequests = output.split('## Key requests')[1];
      assert.ok(keyRequests);
      for (const path of paths) assert.ok(keyRequests.includes(path), `Missing key request for ${path}`);
    }
    for (const output of [JSON.stringify(draft), markdown, json]) {
      assert.doesNotMatch(output, /report-(?:cookie|url|header|body)-fixture/);
      assert.match(output, /redacted/i);
    }
    const images = (await readdir(evidence)).filter((name) => /^step-\d+\.png$/.test(name));
    assert.equal(images.length, draft.report.steps.length);
    for (const image of images) assert.ok(pngSize(await readFile(join(evidence, image))).width > 0);
    expectToolError(await tab.call('report', { action: 'export', dir: stateFolder(harness) }), 'BAD_REQUEST');
  }));
});

test('reports cap steps and per-step key requests while preserving the draft', { timeout: 180_000 }, async () => {
  await withHarness({}, async (harness) => {
    const tab = await openG4Page(harness, 'Report limits', `${harness.urls.main}/small-viewport.html`);
    await tab.report.start('Bounded report');
    await tab.report.step('Step 1');
    await tab.page.evaluate(`Promise.all(Array.from({ length: 6 }, (_, index) =>
      fetch('/order-api?item=' + index).then(response => response.text())))`);
    const { closedStep } = await tab.report.step('Step 2');
    const requests = closedStep?.requests.filter(({ url }) => new URL(url).pathname === '/order-api');
    assert.equal(requests?.length, 6);
    for (const { requestId } of requests.slice(0, 5)) await tab.report.note({ requestId, purpose: 'Order lookup' });
    expectToolError(await tab.call('report', {
      action: 'note', requestId: requests[5].requestId, purpose: 'Sixth key request',
    }), 'BAD_REQUEST');
    for (let index = 3; index <= 60; index++) await tab.report.step(`Step ${index}`);
    expectToolError(await tab.call('report', { action: 'step', step: 'Step 61' }), 'BAD_REQUEST');
    const { report } = await tab.report.get();
    assert.equal(report.steps.length, 60);
    assert.equal(report.steps.at(-1)?.title, 'Step 60');
  });
});
