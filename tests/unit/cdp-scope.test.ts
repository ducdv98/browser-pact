import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { CDP_KNOWN_METHODS } from '../../extension/src/background/cdp-known-methods.ts';
// @ts-expect-error Phase 1 provides extension/src/background/cdp-policy.ts.
import { checkCdpPolicy } from '../../extension/src/background/cdp-policy.ts';

const tabUrl = 'https://shop.example.test/cart';
type Params = Record<string, unknown>;
const check: (method: unknown, params: unknown, currentTabUrl: string) => Params = checkCdpPolicy;
const badRequest = { code: 'BAD_REQUEST' };
const methodDenied = { code: 'CDP_METHOD_DENIED' };

describe('request shape', () => {
  const invalidMethods = [
    '',
    'Runtime',
    'Runtime..enable',
    'runtime.enable',
    'Runtime.Enable',
    'R.enable',
    'Runtime.e',
    `A${'a'.repeat(41)}.enable`,
    `Runtime.e${'a'.repeat(61)}`,
    'Runtime.enable2',
    'Runtime.enable\n',
    123,
    null,
  ];

  for (const method of invalidMethods) {
    test(`refuses malformed method ${JSON.stringify(method)}`, () => {
      assert.throws(() => check(method, {}, tabUrl), badRequest);
    });
  }

  for (const params of [undefined, null, false, 42, 'params', [], { sessionId: 'child-session' }, { sessionId: null }]) {
    test(`refuses malformed params ${JSON.stringify(params)} before the deny-list`, () => {
      assert.throws(() => check('Input.setIgnoreInputEvents', params, tabUrl), badRequest);
    });
  }
});

describe('deny-list', () => {
  const denied: Array<[reason: string, methods: string[]]> = [
    ['reserved for the input gate', ['Input.setIgnoreInputEvents']],
    ['left on, it would swallow the person’s drags', ['Input.setInterceptDrags']],
    ['profile-wide cookies or cache', [
      'Network.getAllCookies',
      'Storage.getCookies',
      'Storage.setCookies',
      'Network.clearBrowserCookies',
      'Storage.clearCookies',
      'Network.clearBrowserCache',
      'Network.setCookieControls',
    ]],
    ['profile-wide state', [
      'Storage.getTrustTokens',
      'Storage.clearTrustTokens',
      'Storage.runBounceTrackingMitigations',
      'Network.enableDeviceBoundSessions',
      'Network.deleteDeviceBoundSession',
      'Network.setIPProtectionProxyBypassEnabled',
      'Browser.addPrivacySandboxEnrollmentOverride',
      'Browser.addPrivacySandboxCoordinatorKeyConfig',
    ]],
    ['acts on the browser or the profile', [
      'Browser.close',
      'Browser.crash',
      'Browser.crashGpuProcess',
      'Browser.executeBrowserCommand',
      'Browser.getBrowserCommandLine',
      'Browser.resetPermissions',
      'Browser.cancelDownload',
      'Browser.setDownloadBehavior',
      'Page.setDownloadBehavior',
    ]],
    ['use browser_tabs', ['Target.createTarget', 'Target.closeTarget']],
    ['browser-wide', [
      'Target.attachToBrowserTarget',
      'Target.exposeDevToolsProtocol',
      'Target.createBrowserContext',
      'Target.disposeBrowserContext',
      'Target.getBrowserContexts',
      'Target.setRemoteLocations',
    ]],
    ['carries a command past these checks; use sessionId', ['Target.sendMessageToTarget']],
    ['beyond the tab', [
      'SystemInfo.getProcessInfo',
      'Memory.getBrowserSamplingProfile',
      'Tracing.requestMemoryDump',
      'Cast.startDesktopMirroring',
      'ServiceWorker.stopAllWorkers',
    ]],
    ['the person decides on Chrome’s warning page', [
      'Security.setIgnoreCertificateErrors',
      'Security.setOverrideCertificateErrors',
      'Security.handleCertificateError',
    ]],
    ['not stopped on take-over; use Fetch.enable', ['Network.setRequestInterception']],
  ];

  function testDenied(method: string, reason: string) {
    test(`refuses ${method} with its exact reason`, () => {
      assert.throws(() => check(method, {}, tabUrl), {
        ...methodDenied,
        message: `${method} is not allowed: ${reason}.`,
      });
    });
  }

  for (const [reason, methods] of denied) {
    for (const method of methods) testDenied(method, reason);
  }

  for (const domain of ['BackgroundService', 'PWA', 'Extensions', 'Tethering']) {
    for (const method of CDP_KNOWN_METHODS) {
      if (method.startsWith(`${domain}.`)) testDenied(method, 'every method acts on the profile or browser');
    }
    testDenied(`${domain}.futureProbe`, 'every method acts on the profile or browser');
  }
});

describe('Page.navigate', () => {
  for (const url of [
    'file:///fixtures/page.html',
    'view-source:file:///fixtures/page.html',
    'filesystem:file:///temporary/page.html',
    'blob:file:///page',
    'externalfile:fixtures/page.html',
  ]) {
    test(`refuses local URL ${url}`, () => {
      assert.throws(() => check('Page.navigate', { url }, tabUrl), {
        ...badRequest,
        message: /serve a local folder over http instead/i,
      });
    });
  }

  test('allows navigation to another web site', () => {
    assert.doesNotThrow(() => check('Page.navigate', { url: 'https://other.test/page' }, tabUrl));
  });
});

describe('Tracing.start', () => {
  const categories = [
    'devtools.timeline',
    'disabled-by-default-devtools.timeline',
    'disabled-by-default-devtools.timeline.frame',
    'disabled-by-default-devtools.timeline.stack',
    'disabled-by-default-v8.cpu_profiler',
    'v8.execute',
    'v8',
    'blink.user_timing',
    'blink.console',
    'loading',
    'latencyInfo',
  ];

  test('allows every listed category as an inclusion and with a leading minus', () => {
    assert.doesNotThrow(() => check('Tracing.start', { categories: categories.join(',') }, tabUrl));
    for (const category of categories) {
      const included = category === 'v8' ? 'loading' : 'v8';
      assert.doesNotThrow(() => check('Tracing.start', { categories: `${included},-${category}` }, tabUrl));
    }
  });

  test('allows every listed key and both tracing backends', () => {
    for (const tracingBackend of ['chrome', 'auto']) {
      assert.doesNotThrow(() => check('Tracing.start', {
        categories: 'devtools.timeline',
        transferMode: 'ReturnAsStream',
        streamFormat: 'json',
        streamCompression: 'none',
        bufferUsageReportingInterval: 1000,
        traceConfig: {
          recordMode: 'recordUntilFull',
          traceBufferSizeInKb: 1024,
          enableSampling: true,
          enableArgumentFilter: true,
          includedCategories: ['devtools.timeline'],
          excludedCategories: ['loading'],
        },
        tracingBackend,
      }, tabUrl));
    }
  });

  const refused: Array<[name: string, params: Record<string, unknown>]> = [
    ['missing categories', {}],
    ['empty categories', { categories: '' }],
    ['unlisted category alongside a listed one', { categories: 'devtools.timeline,gpu' }],
    ['unlisted excluded category', { categories: 'devtools.timeline,-gpu' }],
    ['wildcard category', { categories: 'devtools.timeline,disabled-by-default-devtools.timeline.*' }],
    ['unlisted options key', { categories: 'v8', options: '' }],
    ['unlisted perfettoConfig key', { categories: 'v8', perfettoConfig: '' }],
    ['unlisted traceConfig key', { categories: 'v8', traceConfig: { enableSystrace: false } }],
    ['unlisted tracing backend', { categories: 'v8', tracingBackend: 'system' }],
    ['unlisted includedCategories entry', { categories: 'v8', traceConfig: { includedCategories: ['v8', 'gpu'] } }],
    ['unlisted excludedCategories entry', { categories: 'v8', traceConfig: { excludedCategories: ['loading', 'gpu'] } }],
  ];

  for (const [name, params] of refused) {
    test(`refuses ${name}`, () => {
      assert.throws(() => check('Tracing.start', params, tabUrl), methodDenied);
    });
  }
});

function site(origin: string) {
  return {
    origin,
    url: `${origin}/assets/data.json`,
    host: new URL(origin).hostname,
    storageKey: `${origin}/`,
    cacheId: `${origin}/|assets`,
  };
}

type Site = ReturnType<typeof site>;
type ScopedCase = [method: string, paramsFor: (site: Site) => Params];

const own = site('https://shop.example.test');
const other = site('https://other.test');

describe('site scope', () => {
  const cookie = { name: 'theme', value: 'dark' };
  const loadOptions = { disableCache: false, includeCredentials: true };
  const permission = { name: 'geolocation' };
  const cases: ScopedCase[] = [
    ['Network.setCookie', ({ host }) => ({ ...cookie, domain: host })],
    ['Network.setCookies', ({ host }) => ({ cookies: [{ ...cookie, domain: own.host }, { ...cookie, domain: host }] })],
    ['Network.deleteCookies', ({ url }) => ({ name: cookie.name, url })],
    ['Network.getCookies', ({ url }) => ({ urls: [own.url, url] })],
    ['Network.loadNetworkResource', ({ url }) => ({ url, options: loadOptions })],
    ['Storage.clearDataForOrigin', ({ origin }) => ({ origin, storageTypes: 'indexeddb' })],
    ['Storage.clearDataForStorageKey', ({ storageKey }) => ({ storageKey, storageTypes: 'indexeddb' })],
    ['Storage.getUsageAndQuota', ({ origin }) => ({ origin })],
    ['Storage.overrideQuotaForOrigin', ({ origin }) => ({ origin, quotaSize: 1024 })],
    ['Storage.setStorageBucketTracking', ({ storageKey }) => ({ storageKey, enable: true })],
    ['Storage.deleteStorageBucket', ({ storageKey }) => ({ bucket: { storageKey, name: 'assets' } })],
    ['Storage.setSharedStorageEntry', ({ origin }) => ({ ownerOrigin: origin, key: 'theme', value: 'dark' })],
    ['Storage.deleteSharedStorageEntry', ({ origin }) => ({ ownerOrigin: origin, key: 'theme' })],
    ['Storage.getInterestGroupDetails', ({ origin }) => ({ ownerOrigin: origin, name: 'sample' })],
    ['Storage.setProtectedAudienceKAnonymity', ({ origin }) => ({ owner: origin, name: 'sample', hashes: [] })],
    ['CacheStorage.requestCacheNames', ({ origin }) => ({ securityOrigin: origin })],
    ['CacheStorage.deleteCache', ({ cacheId }) => ({ cacheId })],
    ['CacheStorage.deleteEntry', ({ cacheId }) => ({ cacheId, request: own.url })],
    ['CacheStorage.requestCachedResponse', ({ cacheId }) => ({ cacheId, requestURL: own.url, requestHeaders: [] })],
    ['CacheStorage.requestEntries', ({ cacheId }) => ({ cacheId })],
    ['ServiceWorker.deliverPushMessage', ({ origin }) => ({ origin, registrationId: '1', data: 'test' })],
    ['ServiceWorker.dispatchSyncEvent', ({ origin }) => ({ origin, registrationId: '1', tag: 'test', lastChance: false })],
    ['ServiceWorker.dispatchPeriodicSyncEvent', ({ origin }) => ({ origin, registrationId: '1', tag: 'test' })],
    ['FileSystem.getDirectory', ({ storageKey }) => ({ bucketFileSystemLocator: { storageKey, pathComponents: [] } })],
    ['Browser.grantPermissions', ({ origin }) => ({ origin, permissions: ['geolocation'] })],
    ['Browser.setPermission', ({ origin }) => ({ origin, permission, setting: 'granted' })],
  ];

  for (const method of [
    'Storage.trackCacheStorageForOrigin', 'Storage.untrackCacheStorageForOrigin',
    'Storage.trackIndexedDBForOrigin', 'Storage.untrackIndexedDBForOrigin',
  ]) {
    cases.push([method, ({ origin }) => ({ origin })]);
  }

  for (const method of [
    'Storage.trackCacheStorageForStorageKey', 'Storage.untrackCacheStorageForStorageKey',
    'Storage.trackIndexedDBForStorageKey', 'Storage.untrackIndexedDBForStorageKey',
  ]) {
    cases.push([method, ({ storageKey }) => ({ storageKey })]);
  }

  for (const method of [
    'Storage.clearSharedStorageEntries', 'Storage.getSharedStorageEntries',
    'Storage.getSharedStorageMetadata', 'Storage.resetSharedStorageBudget',
  ]) {
    cases.push([method, ({ origin }) => ({ ownerOrigin: origin })]);
  }

  for (const method of [
    'ServiceWorker.unregister', 'ServiceWorker.skipWaiting',
    'ServiceWorker.startWorker', 'ServiceWorker.updateRegistration',
  ]) {
    cases.push([method, ({ origin }) => ({ scopeURL: `${origin}/app/` })]);
  }

  function testScope(method: string, paramsFor: (site: Site) => Params, field = 'the named site') {
    test(`${method} checks ${field} against the current tab URL`, () => {
      assert.ok(CDP_KNOWN_METHODS.has(method), `${method} is in the generated list`);
      assert.doesNotThrow(() => check(method, paramsFor(own), tabUrl));
      assert.throws(() => check(method, paramsFor(other), tabUrl), methodDenied);
    });
  }

  for (const [method, paramsFor] of cases) testScope(method, paramsFor);

  const database = { databaseName: 'shop' };
  const objectStore = { ...database, objectStoreName: 'items' };
  const databaseOperations: Array<[method: string, params: Params]> = [
    ['IndexedDB.clearObjectStore', objectStore],
    ['IndexedDB.deleteDatabase', database],
    ['IndexedDB.deleteObjectStoreEntries', {
      ...objectStore,
      keyRange: { lower: { type: 'number', number: 1 }, lowerOpen: false, upperOpen: false },
    }],
    ['IndexedDB.getMetadata', objectStore],
    ['IndexedDB.requestData', { ...objectStore, skipCount: 0, pageSize: 10 }],
    ['IndexedDB.requestDatabase', database],
    ['IndexedDB.requestDatabaseNames', {}],
  ];

  for (const [method, params] of databaseOperations) {
    testScope(method, ({ origin }) => ({ ...params, securityOrigin: origin }), 'securityOrigin');
    testScope(method, ({ storageKey }) => ({ ...params, storageKey }), 'storageKey');
    testScope(method, ({ storageKey }) => ({ ...params, storageBucket: { storageKey } }), 'storageBucket.storageKey');
  }

  const domStorageOperations: Array<[method: string, params: Params]> = [
    ['DOMStorage.clear', {}],
    ['DOMStorage.getDOMStorageItems', {}],
    ['DOMStorage.removeDOMStorageItem', { key: 'theme' }],
    ['DOMStorage.setDOMStorageItem', { key: 'theme', value: 'dark' }],
  ];

  for (const [method, params] of domStorageOperations) {
    testScope(method, ({ origin }) => ({
      ...params, storageId: { securityOrigin: origin, isLocalStorage: true },
    }), 'storageId.securityOrigin');
    testScope(method, ({ storageKey }) => ({
      ...params, storageId: { storageKey, isLocalStorage: true },
    }), 'storageId.storageKey');
  }

  testScope('CacheStorage.requestCacheNames', ({ storageKey }) => ({ storageKey }), 'storageKey');
  testScope('CacheStorage.requestCacheNames', ({ storageKey }) => ({
    storageBucket: { storageKey, name: 'assets' },
  }), 'storageBucket.storageKey');
  testScope('CacheStorage.requestEntries', ({ storageKey }) => ({
    cacheId: `${storageKey}|images|assets`,
  }), 'the named bucket cache ID');
  testScope('Network.setCookie', ({ url }) => ({ ...cookie, url }), 'url');
  testScope('Network.deleteCookies', ({ host }) => ({ name: cookie.name, domain: host }), 'domain');
  testScope('Browser.setPermission', ({ origin }) => ({
    origin: own.origin, embeddedOrigin: origin, permission, setting: 'granted',
  }), 'embeddedOrigin');

  test('Network.getCookies defaults to the tab URL when urls is omitted', () => {
    assert.deepEqual(check('Network.getCookies', {}, tabUrl), { urls: [tabUrl] });
  });

  test('cookie domains must match the host even when the URL matches', () => {
    for (const domain of ['example.test', '.example.test']) {
      const params = { ...cookie, url: own.url, domain };
      assert.throws(() => check('Network.setCookie', params, tabUrl), methodDenied);
      assert.throws(() => check('Network.setCookies', {
        cookies: [{ ...cookie, url: own.url }, params],
      }, tabUrl), methodDenied);
      assert.throws(() => check('Network.deleteCookies', { name: cookie.name, domain }, tabUrl), methodDenied);
    }
  });

  test('a matching resource URL stops being in scope after navigation to another site', () => {
    const params = { url: own.url, options: loadOptions };
    assert.doesNotThrow(() => check('Network.loadNetworkResource', params, tabUrl));
    assert.throws(() => check('Network.loadNetworkResource', params, other.url), methodDenied);
  });

  for (const [method, params] of [
    ['IndexedDB.requestDatabaseNames', {}],
    ['CacheStorage.requestCacheNames', {}],
    ['DOMStorage.getDOMStorageItems', { storageId: { isLocalStorage: true } }],
    ['Browser.grantPermissions', { permissions: ['geolocation'] }],
    ['Browser.setPermission', { permission, setting: 'granted' }],
  ] as const) {
    test(`${method} refuses a request with no site identifier`, () => {
      assert.throws(() => check(method, params, tabUrl), methodDenied);
    });
  }

  test('refuses known storage methods whose site cannot be established', () => {
    const unscoped: Array<[method: string, params: Params]> = [
      ['Storage.clearPrivateVerificationTokens', { issuerOrigin: own.origin }],
      ['Storage.deletePrivateVerificationToken', { tokenId: '1' }],
      ['Storage.getAffectedUrlsForThirdPartyCookieMetadata', { firstPartyUrl: own.url, thirdPartyUrls: [other.url] }],
      ['Storage.getPrivateVerificationTokens', {}],
      ['Storage.getPrivateVerificationTokensIssuerConfigs', {}],
      ['Storage.sendPendingAttributionReports', {}],
      ['Storage.setAttributionReportingLocalTestingMode', { enabled: false }],
      ['ServiceWorker.inspectWorker', { versionId: '1' }],
      ['ServiceWorker.stopWorker', { versionId: '1' }],
      ['ServiceWorker.setForceUpdateOnPageLoad', { forceUpdateOnPageLoad: false }],
    ];
    for (const [method, params] of unscoped) {
      assert.ok(CDP_KNOWN_METHODS.has(method), `${method} is in the generated list`);
      assert.throws(() => check(method, params, tabUrl), methodDenied, method);
    }
  });

  test('allows reviewed methods that need no site parameter', () => {
    const siteFree: Array<[method: string, params: Params]> = [
      ['DOMStorage.disable', {}],
      ['DOMStorage.enable', {}],
      ['IndexedDB.disable', {}],
      ['IndexedDB.enable', {}],
      ['ServiceWorker.disable', {}],
      ['ServiceWorker.enable', {}],
      ['Storage.getRelatedWebsiteSets', {}],
      ['Storage.getStorageKey', {}],
      ['Storage.getStorageKeyForFrame', { frameId: 'main-frame' }],
      ['Storage.setAttributionReportingTracking', { enable: true }],
      ['Storage.setInterestGroupAuctionTracking', { enable: true }],
      ['Storage.setInterestGroupTracking', { enable: true }],
      ['Storage.setPrivateVerificationTokensTracking', { enable: true }],
      ['Storage.setSharedStorageTracking', { enable: true }],
    ];
    for (const [method, params] of siteFree) {
      assert.ok(CDP_KNOWN_METHODS.has(method), `${method} is in the generated list`);
      assert.doesNotThrow(() => check(method, params, tabUrl), method);
    }
  });

  for (const domain of ['Storage', 'IndexedDB', 'CacheStorage', 'DOMStorage', 'ServiceWorker', 'FileSystem']) {
    test(`${domain} refuses an unreviewed method at the site-scope check`, () => {
      const method = `${domain}.futureProbe`;
      assert.equal(CDP_KNOWN_METHODS.has(method), false);
      assert.throws(() => check(method, {}, tabUrl), (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.equal('code' in error && error.code, methodDenied.code);
        assert.doesNotMatch(error.message, /is not known to this browser-pact version/);
        return true;
      });
    });
  }
});

describe('known methods', () => {
  test('allows a known method that passes the preceding policy checks', () => {
    assert.ok(CDP_KNOWN_METHODS.has('Runtime.enable'));
    assert.doesNotThrow(() => check('Runtime.enable', {}, tabUrl));
  });

  for (const method of ['Runtime.futureProbe', 'Ab.cd', `A${'a'.repeat(40)}.b${'c'.repeat(60)}`]) {
    test(`refuses well-formed method ${method} absent from the generated list`, () => {
      assert.equal(CDP_KNOWN_METHODS.has(method), false);
      assert.throws(() => check(method, {}, tabUrl), {
        ...methodDenied,
        message: `${method} is not known to this browser-pact version; update browser-pact.`,
      });
    });
  }
});
