import type { ErrorCode } from '../../../shared/protocol.ts';
import { CDP_KNOWN_METHODS } from './cdp-known-methods.ts';

type Params = Record<string, unknown>;
type SiteCheck = (params: Params, tab: URL) => boolean;
type SiteValueCheck = (value: unknown, tab: URL) => boolean;

const methodPattern = /^[A-Z][A-Za-z]{1,40}\.[a-z][A-Za-z]{1,60}$/;
const deniedDomains = new Set(['BackgroundService', 'PWA', 'Extensions', 'Tethering']);
const denialGroups: ReadonlyArray<readonly [reason: string, methods: readonly string[]]> = [
  ['reserved for the input gate', ['Input.setIgnoreInputEvents']],
  ['left on, it would swallow the person’s drags', ['Input.setInterceptDrags']],
  ['profile-wide cookies or cache', [
    'Network.getAllCookies', 'Storage.getCookies', 'Storage.setCookies', 'Network.clearBrowserCookies',
    'Storage.clearCookies', 'Network.clearBrowserCache', 'Network.setCookieControls',
  ]],
  ['profile-wide state', [
    'Storage.getTrustTokens', 'Storage.clearTrustTokens', 'Storage.runBounceTrackingMitigations',
    'Network.enableDeviceBoundSessions', 'Network.deleteDeviceBoundSession', 'Network.setIPProtectionProxyBypassEnabled',
    'Browser.addPrivacySandboxEnrollmentOverride', 'Browser.addPrivacySandboxCoordinatorKeyConfig',
  ]],
  ['acts on the browser or the profile', [
    'Browser.close', 'Browser.crash', 'Browser.crashGpuProcess', 'Browser.executeBrowserCommand',
    'Browser.getBrowserCommandLine', 'Browser.resetPermissions', 'Browser.cancelDownload',
    'Browser.setDownloadBehavior', 'Page.setDownloadBehavior',
  ]],
  ['use browser_tabs', ['Target.createTarget', 'Target.closeTarget']],
  ['browser-wide', [
    'Target.attachToBrowserTarget', 'Target.exposeDevToolsProtocol', 'Target.createBrowserContext',
    'Target.disposeBrowserContext', 'Target.getBrowserContexts', 'Target.setRemoteLocations',
  ]],
  ['carries a command past these checks; use sessionId', ['Target.sendMessageToTarget']],
  ['beyond the tab', [
    'SystemInfo.getProcessInfo', 'Memory.getBrowserSamplingProfile', 'Tracing.requestMemoryDump',
    'Cast.startDesktopMirroring', 'ServiceWorker.stopAllWorkers',
  ]],
  ['the person decides on Chrome’s warning page', [
    'Security.setIgnoreCertificateErrors', 'Security.setOverrideCertificateErrors', 'Security.handleCertificateError',
  ]],
  ['not stopped on take-over; use Fetch.enable', ['Network.setRequestInterception']],
];
const deniedMethods = new Map(denialGroups.flatMap(([reason, methods]) =>
  methods.map((method) => [method, reason] as const),
));

const traceKeys = new Set([
  'categories', 'transferMode', 'streamFormat', 'streamCompression',
  'bufferUsageReportingInterval', 'traceConfig', 'tracingBackend',
]);
const traceConfigKeys = new Set([
  'recordMode', 'traceBufferSizeInKb', 'enableSampling', 'enableArgumentFilter',
  'includedCategories', 'excludedCategories',
]);
const traceCategories = new Set([
  'devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.frame',
  'disabled-by-default-devtools.timeline.stack', 'disabled-by-default-v8.cpu_profiler', 'v8.execute', 'v8',
  'blink.user_timing', 'blink.console', 'loading', 'latencyInfo',
]);

const siteRestrictedDomains = new Set(['Storage', 'IndexedDB', 'CacheStorage', 'DOMStorage', 'ServiceWorker', 'FileSystem']);
const siteFreeMethods = new Set([
  'DOMStorage.disable', 'DOMStorage.enable', 'IndexedDB.disable', 'IndexedDB.enable',
  'ServiceWorker.disable', 'ServiceWorker.enable', 'Storage.getRelatedWebsiteSets',
  'Storage.getStorageKey', 'Storage.getStorageKeyForFrame', 'Storage.setAttributionReportingTracking',
  'Storage.setInterestGroupAuctionTracking', 'Storage.setInterestGroupTracking',
  'Storage.setPrivateVerificationTokensTracking', 'Storage.setSharedStorageTracking',
]);

function fail(code: ErrorCode, message: string): never {
  throw Object.assign(new Error(message), { code });
}

function deny(method: string, reason: string): never {
  return fail('CDP_METHOD_DENIED', `${method} is not allowed: ${reason}.`);
}

function isObject(value: unknown): value is Params {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isLocalUrl(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const url = value.replace(/[\t\r\n]/g, '').replace(/^[\u0000-\u0020]+/, '');
  return /^(?:(?:view-source|filesystem|blob):[\u0000-\u0020]*)*(?:file|externalfile):/i.test(url);
}

function isTraceCategory(value: unknown): value is string {
  return typeof value === 'string' && traceCategories.has(value);
}

function isTraceCategoryList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isTraceCategory);
}

function checkTracing(params: Params): Params {
  const method = 'Tracing.start';
  if (Object.keys(params).some((key) => !traceKeys.has(key))) {
    deny(method, 'an unapproved tracing parameter was supplied');
  }
  if ('tracingBackend' in params && params.tracingBackend !== 'chrome' && params.tracingBackend !== 'auto') {
    deny(method, 'tracingBackend must be chrome or auto');
  }

  const included: string[] = [];
  const excluded: string[] = [];
  if ('categories' in params) {
    if (typeof params.categories !== 'string') deny(method, 'categories must be a comma-separated string');
    for (const token of params.categories.split(',')) {
      const category = token.trim();
      if (category.startsWith('-') && isTraceCategory(category.slice(1))) {
        excluded.push(category.slice(1));
      } else if (isTraceCategory(category)) {
        included.push(category);
      } else {
        deny(method, 'an unapproved trace category was supplied');
      }
    }
    if (!included.length) deny(method, 'at least one approved trace category must be included');
  }

  if ('traceConfig' in params) {
    const config = params.traceConfig;
    if (!isObject(config) || Object.keys(config).some((key) => !traceConfigKeys.has(key))) {
      deny(method, 'traceConfig must contain only approved keys');
    }
    const configIncluded = 'includedCategories' in config ? config.includedCategories : included;
    const configExcluded = 'excludedCategories' in config ? config.excludedCategories : excluded;
    if (!isTraceCategoryList(configIncluded) || !configIncluded.length || !isTraceCategoryList(configExcluded)) {
      deny(method, 'traceConfig must include at least one approved category and use only approved categories');
    }
    // Keep the config scoped even when the legacy categories string supplies the filters.
    return { ...params, traceConfig: { ...config, includedCategories: configIncluded, excludedCategories: configExcluded } };
  }
  if (!included.length) deny(method, 'at least one approved trace category must be included');
  return params;
}

function webUrl(value: unknown): URL | undefined {
  if (typeof value !== 'string') return;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' || url.protocol === 'http:') return url;
  } catch {
    return;
  }
}

function ownOrigin(value: unknown, tab: URL): boolean {
  return webUrl(value)?.origin === tab.origin;
}

function ownStorageKey(value: unknown, tab: URL): boolean {
  // A partitioned key contains scope information beyond its embedded origin.
  return value === `${tab.origin}/` || value === tab.origin;
}

function ownBucket(value: unknown, tab: URL): boolean {
  return isObject(value) && ownStorageKey(value.storageKey, tab);
}

function ownCache(value: unknown, tab: URL): boolean {
  if (typeof value !== 'string') return false;
  const separator = value.indexOf('|');
  return separator > 0 && ownStorageKey(value.slice(0, separator), tab);
}

function siteField(name: string, check: SiteValueCheck = ownOrigin): SiteCheck {
  return (params, tab) => check(params[name], tab);
}

function siteFields(fields: Record<string, SiteValueCheck>): SiteCheck {
  const checks = Object.entries(fields);
  return (params, tab) => {
    const supplied = checks.filter(([name]) => name in params);
    return supplied.length > 0 && supplied.every(([name, check]) => check(params[name], tab));
  };
}

const origin = siteField('origin');
const storageKey = siteField('storageKey', ownStorageKey);
const ownerOrigin = siteField('ownerOrigin');
const scopeUrl = siteField('scopeURL');
const cacheId = siteField('cacheId', ownCache);
const storageSelectors = siteFields({ securityOrigin: ownOrigin, storageKey: ownStorageKey, storageBucket: ownBucket });
const domStorageSelectors = siteFields({ securityOrigin: ownOrigin, storageKey: ownStorageKey });
const domStorage: SiteCheck = ({ storageId }, tab) => isObject(storageId) && domStorageSelectors(storageId, tab);
const cookieSelectors = siteFields({
  url: ownOrigin,
  domain: (value, tab) => typeof value === 'string' && value.replace(/^\./, '').toLowerCase() === tab.hostname,
});
const cookie: SiteCheck = (params, tab) => cookieSelectors(params, tab) && (
  !('partitionKey' in params) || (isObject(params.partitionKey) && ownOrigin(params.partitionKey.topLevelSite, tab))
);

const siteScopedMethods = new Map<string, SiteCheck>([
  ['Browser.grantPermissions', origin],
  ['Browser.setPermission', (params, tab) => origin(params, tab) && (
    !('embeddedOrigin' in params) || ownOrigin(params.embeddedOrigin, tab)
  )],
  ['CacheStorage.deleteCache', cacheId],
  ['CacheStorage.deleteEntry', cacheId],
  ['CacheStorage.requestCacheNames', storageSelectors],
  ['CacheStorage.requestCachedResponse', cacheId],
  ['CacheStorage.requestEntries', cacheId],
  ['DOMStorage.clear', domStorage],
  ['DOMStorage.getDOMStorageItems', domStorage],
  ['DOMStorage.removeDOMStorageItem', domStorage],
  ['DOMStorage.setDOMStorageItem', domStorage],
  ['FileSystem.getDirectory', siteField('bucketFileSystemLocator', ownBucket)],
  ['IndexedDB.clearObjectStore', storageSelectors],
  ['IndexedDB.deleteDatabase', storageSelectors],
  ['IndexedDB.deleteObjectStoreEntries', storageSelectors],
  ['IndexedDB.getMetadata', storageSelectors],
  ['IndexedDB.requestData', storageSelectors],
  ['IndexedDB.requestDatabase', storageSelectors],
  ['IndexedDB.requestDatabaseNames', storageSelectors],
  ['Network.deleteCookies', cookie],
  ['Network.getCookies', ({ urls }, tab) => Array.isArray(urls) && urls.length > 0 && urls.every((url) => ownOrigin(url, tab))],
  ['Network.loadNetworkResource', siteField('url')],
  ['Network.setCookie', cookie],
  ['Network.setCookies', ({ cookies }, tab) => Array.isArray(cookies) && cookies.length > 0 &&
    cookies.every((entry) => isObject(entry) && cookie(entry, tab))],
  ['ServiceWorker.deliverPushMessage', origin],
  ['ServiceWorker.dispatchPeriodicSyncEvent', origin],
  ['ServiceWorker.dispatchSyncEvent', origin],
  ['ServiceWorker.skipWaiting', scopeUrl],
  ['ServiceWorker.startWorker', scopeUrl],
  ['ServiceWorker.unregister', scopeUrl],
  ['ServiceWorker.updateRegistration', scopeUrl],
  ['Storage.clearDataForOrigin', origin],
  ['Storage.clearDataForStorageKey', storageKey],
  ['Storage.clearSharedStorageEntries', ownerOrigin],
  ['Storage.deleteSharedStorageEntry', ownerOrigin],
  ['Storage.deleteStorageBucket', siteField('bucket', ownBucket)],
  ['Storage.getInterestGroupDetails', ownerOrigin],
  ['Storage.getSharedStorageEntries', ownerOrigin],
  ['Storage.getSharedStorageMetadata', ownerOrigin],
  ['Storage.getUsageAndQuota', origin],
  ['Storage.overrideQuotaForOrigin', origin],
  ['Storage.resetSharedStorageBudget', ownerOrigin],
  ['Storage.setProtectedAudienceKAnonymity', siteField('owner')],
  ['Storage.setSharedStorageEntry', ownerOrigin],
  ['Storage.setStorageBucketTracking', storageKey],
  ['Storage.trackCacheStorageForOrigin', origin],
  ['Storage.trackCacheStorageForStorageKey', storageKey],
  ['Storage.trackIndexedDBForOrigin', origin],
  ['Storage.trackIndexedDBForStorageKey', storageKey],
  ['Storage.untrackCacheStorageForOrigin', origin],
  ['Storage.untrackCacheStorageForStorageKey', storageKey],
  ['Storage.untrackIndexedDBForOrigin', origin],
  ['Storage.untrackIndexedDBForStorageKey', storageKey],
]);

export const CDP_POLICY_KEYS = Object.freeze({
  deniedDomains: Object.freeze([...deniedDomains]),
  deniedMethods: Object.freeze([...deniedMethods.keys()]),
  siteRestrictedDomains: Object.freeze([...siteRestrictedDomains]),
  siteScopedMethods: Object.freeze([...siteScopedMethods.keys()]),
  siteFreeMethods: Object.freeze([...siteFreeMethods]),
});

export function checkCdpPolicy(method: unknown, params: unknown, currentTabUrl: string): Params {
  if (typeof method !== 'string' || !methodPattern.test(method)) {
    fail('BAD_REQUEST', 'Invalid CDP method name.');
  }
  if (!isObject(params) || 'sessionId' in params) {
    fail('BAD_REQUEST', 'CDP params must be an object. Pass sessionId separately.');
  }

  const domain = method.slice(0, method.indexOf('.'));
  const reason = deniedMethods.get(method);
  if (reason) deny(method, reason);
  if (deniedDomains.has(domain)) deny(method, 'every method acts on the profile or browser');

  if (method === 'Page.navigate' && isLocalUrl(params.url)) {
    fail('BAD_REQUEST', 'Local pages are unavailable to agents. Serve a local folder over http instead.');
  }
  let checkedParams = method === 'Tracing.start' ? checkTracing(params) : params;

  const checkSite = siteScopedMethods.get(method);
  if (checkSite) {
    if (method === 'Network.getCookies' && !('urls' in checkedParams)) {
      checkedParams = { ...checkedParams, urls: [currentTabUrl] };
    }
    const tab = webUrl(currentTabUrl);
    if (!tab || !checkSite(checkedParams, tab)) deny(method, 'the command must name only the current tab’s site');
  } else if (siteRestrictedDomains.has(domain) && !siteFreeMethods.has(method)) {
    deny(method, 'its site scope has not been reviewed');
  }

  if (!CDP_KNOWN_METHODS.has(method)) {
    fail('CDP_METHOD_DENIED', `${method} is not known to this browser-pact version; update browser-pact.`);
  }
  if (domain === 'Input') fail('UNSUPPORTED', 'Raw CDP input requires the input gate available in Phase 2.');

  return checkedParams;
}
