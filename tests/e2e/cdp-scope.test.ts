import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withHarness } from './harness.ts';
import { createSpace, expectToolError, toolResult } from './g1-tools.ts';

test('raw CDP can read this tab’s site data and refuses profile-wide and cross-site reads', async () => {
  await withHarness({}, async (harness) => {
    const { callTool, person, urls } = harness;
    const ownUrl = `${urls.main}/cdp-scope.html`;
    const otherUrl = `${urls.localhost}/cdp-scope.html`;
    const ownPage = await person.open(ownUrl);
    const otherPage = await person.open(otherUrl);
    assert.equal(await ownPage.evaluate('document.cookie'), 'fixture=127.0.0.1');
    assert.equal(await otherPage.evaluate('document.cookie'), 'fixture=localhost');

    const { tabId } = await createSpace(harness, 0, 'CDP scope', ownUrl);
    const cdp = (method: string, params?: object) => callTool(0, 'browser_cdp', { tabId, method, params });
    const { cookies } = toolResult<{ cookies: { name: string; domain: string }[] }>(await cdp('Network.getCookies'));
    assert.deepEqual(cookies.map(({ name, domain }) => ({ name, domain })), [{ name: 'fixture', domain: '127.0.0.1' }]);

    const quota = toolResult<{ quota: number }>(await cdp('Storage.getUsageAndQuota', { origin: urls.main }));
    assert.ok(quota.quota > 0, 'Chrome should report quota for the tab’s origin');

    const profileWide = expectToolError(await cdp('Storage.getCookies'), 'CDP_METHOD_DENIED');
    assert.equal(profileWide, 'CDP_METHOD_DENIED: Storage.getCookies is not allowed: profile-wide cookies or cache.');
    expectToolError(await cdp('Network.getCookies', { urls: [ownUrl, otherUrl] }), 'CDP_METHOD_DENIED');
    expectToolError(await cdp('Storage.getUsageAndQuota', { origin: urls.localhost }), 'CDP_METHOD_DENIED');

    toolResult(await callTool(0, 'browser_navigate', { tabId, url: otherUrl }));
    const afterNavigation = toolResult<typeof quota>(await cdp('Storage.getUsageAndQuota', { origin: urls.localhost }));
    assert.ok(afterNavigation.quota > 0, 'Chrome should report quota for the tab’s new origin');
    expectToolError(await cdp('Storage.getUsageAndQuota', { origin: urls.main }), 'CDP_METHOD_DENIED');
  });
});
