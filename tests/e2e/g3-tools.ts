import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import type { SpaceSummary } from '../../shared/protocol.ts';
import { toolResult, waitFor } from './g1-tools.ts';
import type { withHarness } from './harness.ts';
import { dockOn } from './person.ts';
import { missingFeature } from './placeholder.ts';
import { switchWaylandWindow, tapWaylandKey } from './wayland-keyboard.ts';

export type Harness = Parameters<Parameters<typeof withHarness>[1]>[0];
export type PersonPage = Awaited<ReturnType<Harness['person']['connectTab']>>;
type Worker = Awaited<ReturnType<Harness['browser']['attach']>>;

export const overviewUrl = (harness: Harness) => `chrome-extension://${harness.extensionId}/overview.html`;
export const hook = (name: string) => `[data-testid="${name}"]`;

export async function requireOverview(harness: Harness) {
  // Chrome reports a missing packaged resource as a rejected fetch.
  const exists = await harness.person.extension.evaluate<boolean>(
    `fetch(${JSON.stringify(overviewUrl(harness))}).then(response => response.ok, () => false)`,
  );
  if (!exists) missingFeature('Overview page');
}

export async function openOverview(harness: Harness) {
  await requireOverview(harness);
  return harness.person.open(overviewUrl(harness));
}

export function extensionWorkerTarget(harness: Harness) {
  return harness.browser.send<{ targetInfos: { targetId: string; type: string; url: string }[] }>('Target.getTargets')
    .then(({ targetInfos }) => targetInfos.find(({ type, url }) =>
      type === 'service_worker' && url.startsWith(`chrome-extension://${harness.extensionId}/`)));
}

export async function extensionWorker(harness: Harness): Promise<Worker> {
  const worker = await waitFor(() => extensionWorkerTarget(harness), Boolean, 'The extension worker should be running');
  assert.ok(worker);
  return harness.browser.attach(worker.targetId);
}

/**
 * Chrome's answer to one debugger command stays back until `goOn`, so that something can happen in the middle of an
 * action on a machine of any speed. `match` is an expression over `method` and `params`; `count` picks the nth match.
 */
export async function holdAnswer(worker: Worker, match: string, count = 1) {
  await worker.evaluate(`{
    const send = chrome.debugger.sendCommand.bind(chrome.debugger);
    const { promise, resolve } = Promise.withResolvers();
    let left = ${count};
    globalThis.answerHeld = false;
    globalThis.goOn = resolve;
    chrome.debugger.sendCommand = async (target, method, params) => {
      const result = await send(target, method, params);
      if (${match} && --left === 0) { globalThis.answerHeld = true; await promise; }
      return result;
    };
  }`);
  return {
    held: () => waitFor(() => worker.evaluate<boolean>('answerHeld'), Boolean, 'Chrome should have taken the command'),
    goOn: () => worker.evaluate('void goOn()'),
  };
}

export const windows = (harness: Harness) =>
  harness.person.extension.evaluate<chrome.windows.Window[]>('chrome.windows.getAll({ populate: true })');

export async function focusWindow(harness: Harness, id: number) {
  const wayland = process.env.E2E_OZONE_PLATFORM === 'wayland';
  const headless = (process.env.E2E_HEADLESS ?? (process.platform === 'linux' ? '1' : '0')) === '1';
  const focus = () => harness.person.extension.evaluate(`(async () => {
    // Headless Chrome can leave the old window focused when another activates.
    if (${headless}) {
      for (const window of await chrome.windows.getAll()) {
        if (window.focused && window.id !== undefined && window.id !== ${id}) {
          await chrome.windows.update(window.id, { focused: false });
        }
      }
    }
    await chrome.windows.update(${id}, { focused: true });
  })()`);
  if (!wayland) await focus();
  let attempts = 0;
  await waitFor(async () => {
    const window = await harness.person.window(id);
    // The key reaches Chrome through the compositor, so it can arrive after the focus request.
    if (!wayland || window.focused) return window;
    // Chrome gets the key only while one of its windows has the focus. Otherwise switch windows first.
    await (++attempts % 3 ? tapWaylandKey() : switchWaylandWindow());
    await focus();
    await delay(100);
    const asked = await harness.person.window(id);
    if (asked.focused) return asked;
    const focusedWindows = (await windows(harness)).filter((other) => other.focused).map((other) => other.id);
    return { ...asked, attempts, focusedWindows };
  }, (window) => window.focused, 'Chrome should focus the requested window');
}

export const focusedWindow = (harness: Harness) =>
  harness.person.extension.evaluate<number>('chrome.windows.getLastFocused().then(window => window.id)');

export async function spaces(harness: Harness, agent = 0) {
  return toolResult<{ spaces: SpaceSummary[] }>(await harness.callTool(agent, 'spaces_list')).spaces;
}

export function textAt(page: PersonPage, selector: string) {
  return page.evaluate<string | null>(`document.querySelector(${JSON.stringify(selector)})?.textContent?.trim() ?? null`);
}

export async function clickAt(page: PersonPage, selector: string) {
  const point = await waitFor(
    () => page.evaluate<{ x: number; y: number } | null>(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      if (!element || element.disabled || !element.checkVisibility()) return null;
      element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const box = element.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    })()`),
    Boolean, `Expected a visible control at ${selector}`,
  );
  assert.ok(point);
  await page.click(point);
}

export function overlayHook(page: PersonPage, name: string) {
  return dockOn(page).find(({ attributes = [] }) =>
    attributes.some((value, index) => index % 2 === 0 && value === 'data-testid' && attributes[index + 1] === name));
}

export async function overlayNode(page: PersonPage, name: string) {
  const node = await waitFor(() => overlayHook(page, name), Boolean, `Expected overlay hook ${name}`);
  assert.ok(node);
  return node;
}

export async function inspectOverlay<T>(page: PersonPage, nodeId: number, functionDeclaration: string) {
  const { object } = await page.command<{ object: { objectId: string } }>('DOM.resolveNode', { nodeId });
  try {
    const { result, exceptionDetails } = await page.command<{ result: { value: T }; exceptionDetails?: unknown }>(
      'Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration, returnByValue: true },
    );
    assert.equal(exceptionDetails, undefined);
    return result.value;
  } finally {
    await page.command('Runtime.releaseObject', { objectId: object.objectId });
  }
}
