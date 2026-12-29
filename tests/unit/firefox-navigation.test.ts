import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { FirefoxNavigation } from '../../extension/src/background/firefox-navigation.ts';
import type { SendFirefoxStep } from '../../extension/src/background/firefox-navigation.ts';
import type { SpaceTab } from '../../extension/src/background/spaces.ts';
import { commandDeadlineMs } from '../../firefox/holder-wire.ts';
import type { FirefoxStep } from '../../shared/firefox-commands.ts';

const seedPage = 'moz-extension://id/firefox-tab.html';

function browserApi(t: TestContext, api: { frames?: number[]; scripts?: unknown[] }) {
  let url = 'about:blank';
  Object.defineProperty(globalThis, 'chrome', { configurable: true, value: {
    runtime: { getURL: () => seedPage },
    tabs: { update: async (_: number, options: { url: string }) => { url = options.url; } },
    webNavigation: { getAllFrames: async () => (api.frames ?? [7]).map((frameId) => ({ frameId })) },
    scripting: { executeScript: async (injection: unknown) => { api.scripts?.push(injection); } },
  } });
  t.after(() => Reflect.deleteProperty(globalThis, 'chrome'));
  return { get url() { return url; } };
}

const tab = { tabId: 3 } as SpaceTab;
const mutate = async <T>(run: () => T | Promise<T>) => run();
const observe = () => ({ ready: Promise.resolve(), dispose() {} });
const page = { url: 'about:blank', title: '', loaded: true, matched: false, invalid: false };

test('a reload after an interrupted setup leaves the private setup page', async (t) => {
  const browser = browserApi(t, {});
  const navigation = new FirefoxNavigation();
  const signal = new AbortController().signal;
  const steps: FirefoxStep[] = [];
  const approve = (interrupt: boolean) => (async (step: FirefoxStep) => {
    steps.push(step);
    if (step.kind === 'context') return 'context';
    if (interrupt) throw new Error('interrupted');
    return page;
  }) as SendFirefoxStep;
  const navigate = (url: string, args: object, interrupt = false) => navigation.navigate(
    tab, { tabId: 3, ...args }, { url } as chrome.tabs.Tab, approve(interrupt),
    async () => ({ url: browser.url }) as chrome.tabs.Tab, mutate, signal, observe);
  await assert.rejects(navigate('about:blank', { url: 'https://page.test/' }, true), /interrupted/);
  steps.length = 0;
  await navigate(browser.url, { reload: true });
  assert.partialDeepStrictEqual(steps[0], { kind: 'navigate', url: 'about:blank' });
});

test('nothing more is injected into a tab once the Agent may not change it', async (t) => {
  const scripts: unknown[] = [];
  browserApi(t, { frames: [], scripts });
  let revoked = false;
  const guarded = async <T>(run: () => T | Promise<T>) => {
    if (revoked) throw new Error('control revoked');
    const result = await run();
    revoked = true;
    return result;
  };
  await assert.rejects(new FirefoxNavigation().navigate(
    { tabId: 4 } as SpaceTab, { tabId: 4, reload: true }, { url: 'https://page.test/' } as chrome.tabs.Tab,
    (async () => null) as SendFirefoxStep, async () => ({}) as chrome.tabs.Tab, guarded, new AbortController().signal, observe));
  assert.equal(scripts.length, 1);
});

test('a navigation may take as long as browser_navigate allows', () => {
  assert.ok(commandDeadlineMs('browsingContext.navigate') > 120_000);
  assert.ok(commandDeadlineMs('browsingContext.reload') > 120_000);
  assert.equal(commandDeadlineMs('script.callFunction'), 60_000);
});

test('a blank tab whose page has written content is not navigated away to set something on it', async (t) => {
  const browser = browserApi(t, {});
  Object.assign(chrome.scripting, { executeScript: async () => [{ result: true }] });
  const steps: FirefoxStep[] = [];
  const context = await new FirefoxNavigation().contextToSet(tab, { url: 'about:blank' } as chrome.tabs.Tab,
    (async (step: FirefoxStep) => { steps.push(step); return 'context'; }) as SendFirefoxStep,
    async () => ({ url: browser.url }) as chrome.tabs.Tab, mutate, new AbortController().signal);
  assert.equal(context, 'context');
  assert.equal(browser.url, 'about:blank');
  assert.deepEqual(steps.map(({ kind }) => kind), ['context']);
});
