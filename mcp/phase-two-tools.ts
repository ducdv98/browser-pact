import type { z } from 'zod';
import { ProtocolFailure } from '../shared/protocol-error.ts';
import type { InputStep, JsonObject, SpaceSummary } from '../shared/protocol.ts';
import type { BrokerClient } from './broker-client.ts';
import { Blocks, json, text } from './blocks.ts';
import { Engine, fail } from './engine.ts';
import type { Resolved, TabState } from './engine.ts';
import { chordSteps, keyDescriptor } from './keys.ts';
import { declaration, elementState, expression, focusDeps, focusReport, placeAfterFrames, readScroll, trackScroll, type ScrollReport } from './page-scripts.ts';
import { tools } from './tool-schemas.ts';
import { mergeEmulation } from './emulation.ts';
import type { Emulation } from './emulation.ts';
import { buildDragPaths } from '../shared/drag-paths.ts';
import { chmod, copyFile, mkdir, open as openFile, stat } from 'node:fs/promises';
import { checkHostPath } from './evaluation-file.ts';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve as resolvePath } from 'node:path';
import { resolveStateFolder } from '../shared/identity.ts';
import { isLocalUrl, LOCAL_URL_MESSAGE } from '../shared/local-url.ts';

type Register = <Schema extends z.ZodType>(
  tool: { name: string; inputSchema: Schema }, run: (args: z.output<Schema>) => Promise<unknown>,
) => void;

function definition<Name extends (typeof tools)[number]['name']>(name: Name) {
  return tools.find((tool): tool is Extract<(typeof tools)[number], { name: Name }> => tool.name === name)!;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const BUTTONS = { left: 1, right: 2, middle: 4 } as const;
const clip = (value: string, max: number) => Array.from(value).slice(0, max).join('');

interface ActionOptions {
  tabId: number;
  requests?: boolean;
  waitForText?: string;
  waitTimeoutMs?: number;
  snapshot?: boolean;
  snapshotScope?: 'viewport' | 'full_page';
}

const MODAL_SCRIPT = () => {
  const dialogs = Array.from(document.querySelectorAll('dialog[open], [aria-modal="true"]')).filter((element) => {
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  });
  const dialog = dialogs.at(-1);
  if (!dialog) return null;
  const collapse = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();
  const labelled = dialog.getAttribute('aria-labelledby')?.split(/\s+/).map((id) => document.getElementById(id)?.textContent).join(' ');
  const name = collapse(labelled) || collapse(dialog.getAttribute('aria-label')) || collapse(dialog.querySelector('h1,h2,h3,h4,[role=heading]')?.textContent);
  const buttons = Array.from(dialog.querySelectorAll('button, [role=button], input[type=button], input[type=submit]'))
    .map((button) => collapse((button as HTMLInputElement).value || button.textContent)).filter(Boolean);
  return { name, buttons };
};

const COUNT_TEXT_SCRIPT = (needle: string) => {
  const collapse = (value: string) => value.replace(/\s+/g, ' ');
  const count = (root: Document | ShadowRoot, depth: number): number => {
    let total = 0;
    const body = root instanceof Document ? root.body : root;
    const content = collapse((body as HTMLElement | ShadowRoot & { innerText?: string })?.textContent ?? '');
    for (let at = content.indexOf(needle); at >= 0; at = content.indexOf(needle, at + 1)) total += 1;
    if (depth < 5) {
      for (const element of root.querySelectorAll('*')) {
        if (element.shadowRoot) total += count(element.shadowRoot, depth + 1);
        if (element instanceof HTMLIFrameElement) {
          try { if (element.contentDocument) total += count(element.contentDocument, depth + 1); } catch { /* cross-site */ }
        }
      }
    }
    return total;
  };
  return count(document, 0);
};

const SETTLE_SCRIPT = () => new Promise<boolean>((resolve) => {
  let timer: ReturnType<typeof setTimeout>;
  const done = () => { observer.disconnect(); resolve(true); };
  const observer = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(done, 120); });
  observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  timer = setTimeout(done, 120);
  setTimeout(done, 1_500);
});

export function registerPhaseTwo(handle: Register, broker: BrokerClient, engine: Engine) {

  /** A page that opens a JavaScript dialog is frozen until it is answered; give up on a page call once one is open. */
  async function unlessDialog<T>(tabId: number, promise: Promise<T>): Promise<T | undefined> {
    const state = engine.tab(tabId);
    let complete = false;
    const frozen = (async () => { while (!complete && !state.dialog) await sleep(10); return undefined; })();
    void promise.catch(() => undefined);
    try {
      return await Promise.race([promise, frozen]);
    } finally {
      complete = true;
    }
  }

  async function spaceOfTab(tabId: number) {
    const { spaces } = await broker.request<{ spaces: SpaceSummary[] }>('spaces.list', {});
    return spaces.find((space) => space.tabs.some((tab) => tab.tabId === tabId));
  }

  async function settle(tabId: number, state: TabState) {
    const deadline = performance.now() + 1_500;
    while (engine.inFlight(state) > 0 && performance.now() < deadline) await sleep(25);
    await engine.evaluate(tabId, expression(SETTLE_SCRIPT), { awaitPromise: true }).catch(() => undefined);
  }

  async function snapshotBlock(tabId: number, scope: 'viewport' | 'full_page', state: TabState) {
    const space = await spaceOfTab(tabId);
    if (state.dialog) return 'snapshot skipped: a JavaScript dialog is open';
    if (space && space.control !== 'AGENT_CONTROL') return 'snapshot skipped: control changed';
    try {
      await settle(tabId, state);
      return await engine.snapshotText(tabId, { scope });
    } catch (error) {
      if (error instanceof ProtocolFailure) return `snapshot skipped: ${error.message}`;
      throw error;
    }
  }

  /** After an action, the snapshot starts with url and title only when they changed since the agent last saw them. */
  function omitUnchanged(snapshot: string, changed: { url: boolean; title: boolean }) {
    return snapshot.split('\n').filter((line, index) => !(index === 0 && !changed.url && line.startsWith('url: '))
      && !(index <= 1 && !changed.title && line.startsWith('title: '))).join('\n');
  }

  async function runAction(options: ActionOptions, perform: (state: TabState) => Promise<JsonObject>) {
    const watch = engine.watchControl(options.tabId);
    try {
      return await Promise.race([runActionBody(options, perform), watch.failed]);
    } finally {
      watch.dispose();
    }
  }

  async function runActionBody(options: ActionOptions, perform: (state: TabState) => Promise<JsonObject>) {
    const { tabId } = options;
    const state = await engine.ensureTab(tabId);
    const before = await engine.pageState(tabId).catch(() => ({ url: state.lastUrl ?? '', title: state.lastTitle ?? '' }));
    state.lastUrl ??= before.url;
    state.lastTitle ??= before.title;
    const startedAt = performance.now();
    const navigations = state.navigations;
    const sameDocument = state.sameDocument;
    const windowOpens = state.windowOpens;
    const spaceBefore = await spaceOfTab(tabId);
    const tabsBefore = new Set(spaceBefore?.tabs.map((tab) => tab.tabId));
    const modalBefore = await engine.evaluate(tabId, expression(MODAL_SCRIPT)).catch(() => null);
    let baseline = 0;
    if (options.waitForText) baseline = await engine.evaluate<number>(tabId, expression(COUNT_TEXT_SCRIPT, [options.waitForText])).catch(() => 0);
    const result = await perform(state);

    // A JavaScript dialog freezes the page: report it and touch nothing else until it is answered.
    // Either the page answers a probe, or a dialog it opened has frozen it.
    const answered = engine.evaluate(tabId, '0').then(() => true, () => true);
    const frozen = (async () => { for (let i = 0; i < 400 && !state.dialog; i += 1) await sleep(10); return false; })();
    await Promise.race([answered, frozen]);
    const openDialog = state.dialog as TabState['dialog'];
    if (openDialog) {
      const receipt: JsonObject = { ...result, dialog: { type: openDialog.type, message: openDialog.message } };
      if (options.snapshot) return new Blocks([json(receipt), text('snapshot skipped: a JavaScript dialog is open')]);
      return receipt;
    }

    // Wait up to one second for the requests the action started to finish.
    const waitEnd = performance.now() + 1_000;
    while (engine.inFlight(state) > 0 && performance.now() < waitEnd) await sleep(25);

    if (options.waitForText) {
      const deadline = performance.now() + (options.waitTimeoutMs ?? 10_000);
      for (;;) {
        const count = await engine.evaluate<number>(tabId, expression(COUNT_TEXT_SCRIPT, [options.waitForText])).catch(() => 0);
        if (count > baseline) break;
        if (performance.now() > deadline) {
          fail('TIMEOUT', `The action ran, but "${options.waitForText}" did not appear within ${options.waitTimeoutMs ?? 10_000} ms. Do not repeat the action; check the page.`);
        }
        await sleep(50);
      }
    }
    await sleep(100);
    const receipt: JsonObject = { ...result };
    if (options.requests !== false) {
      const { requests, telemetry } = engine.requestSummary(state, startedAt);
      if (requests.length) receipt.requests = requests as unknown as JsonObject[];
      if (telemetry) receipt.telemetry = telemetry;
    } else {
      const { telemetry } = engine.requestSummary(state, startedAt);
      if (telemetry) receipt.telemetry = telemetry;
    }
    if (state.navigations > navigations) receipt.navigated = true;
    else if (state.sameDocument > sameDocument) receipt.navigated = 'same-document';
    const modalAfter = await engine.evaluate<{ name: string; buttons: string[] } | null>(tabId, expression(MODAL_SCRIPT)).catch(() => null);
    if (modalAfter && !modalBefore) receipt.modal = modalAfter;
    // A popup joins the Space a moment after the page opens it.
    const opened = state.windowOpens - windowOpens;
    let spaceAfter = await spaceOfTab(tabId);
    for (let wait = 0; opened > 0 && wait < 40 && (spaceAfter?.tabs.filter((tab) => !tabsBefore.has(tab.tabId)).length ?? 0) < opened; wait += 1) {
      await sleep(50);
      spaceAfter = await spaceOfTab(tabId);
    }
    const popups = spaceAfter?.tabs.filter((tab) => !tabsBefore.has(tab.tabId)).map((tab) => ({ tabId: tab.tabId, url: tab.url ?? '' })) ?? [];
    if (popups.length) receipt.popups = popups;
    if (state.dialog) receipt.dialog = { type: state.dialog.type, message: state.dialog.message };
    const after = await engine.pageState(tabId).catch(() => undefined);
    if (after) {
      if (after.url !== state.lastUrl) receipt.url = after.url;
      if (after.title !== state.lastTitle) receipt.title = after.title;
      state.lastUrl = after.url;
      state.lastTitle = after.title;
    }
    if (options.snapshot) {
      const snapshot = await snapshotBlock(tabId, options.snapshotScope ?? 'viewport', state);
      return new Blocks([json(receipt), text(omitUnchanged(snapshot, { url: 'url' in receipt, title: 'title' in receipt }))]);
    }
    return receipt;
  }

  function stepsForClick(point: { x: number; y: number }, button: 'left' | 'right' | 'middle', clickCount: number, humanlike: boolean, from?: { x: number; y: number }) {
    const steps: InputStep[] = [];
    if (humanlike && from) {
      const count = 14;
      for (let i = 1; i < count; i += 1) {
        const t = i / count;
        const ease = t * t * (3 - 2 * t);
        const bend = Math.sin(Math.PI * t) * 24;
        steps.push({
          method: 'Input.dispatchMouseEvent', delayMs: 8,
          params: { type: 'mouseMoved', x: from.x + (point.x - from.x) * ease + bend, y: from.y + (point.y - from.y) * ease - bend, button: 'none', buttons: 0 },
        });
      }
    }
    steps.push({ method: 'Input.dispatchMouseEvent', params: { type: 'mouseMoved', x: point.x, y: point.y, button: 'none', buttons: 0 } });
    for (let count = 1; count <= clickCount; count += 1) {
      steps.push({
        method: 'Input.dispatchMouseEvent', delayMs: count > 1 ? 40 : undefined,
        params: { type: 'mousePressed', x: point.x, y: point.y, button, buttons: BUTTONS[button], clickCount: count },
      });
      steps.push({
        method: 'Input.dispatchMouseEvent',
        params: { type: 'mouseReleased', x: point.x, y: point.y, button, buttons: 0, clickCount: count },
      });
    }
    return steps;
  }

  const labelFor = (label: string | undefined, fallback: string) => clip(label ?? fallback, 60);

  async function clickTarget(tabId: number, resolved: Resolved, args: {
    button: 'left' | 'right' | 'middle'; clickCount: number; humanlike?: boolean; label?: string; mark?: boolean;
  }) {
    const state = engine.tab(tabId);
    const steps = stepsForClick(resolved.point, args.button, args.clickCount, args.humanlike ?? false, state.lastPointer);
    if (args.mark) steps[steps.length - 1].focus = { mark: true };
    await engine.inputBatch(tabId, steps, labelFor(args.label, 'Clicking'));
    state.lastPointer = resolved.point;
  }

  handle(definition('browser_snapshot'), async ({ tabId, scope, maxLines, root }) => {
    const state = await engine.ensureTab(tabId);
    const snapshot = await engine.snapshotText(tabId, { scope, maxLines, root });
    const page = await engine.pageState(tabId).catch(() => undefined);
    if (page) { state.lastUrl = page.url; state.lastTitle = page.title; }
    return new Blocks([text(snapshot)]);
  });

  handle(definition('browser_click'), async (args) => runAction(args, async () => {
    const resolved = await engine.resolve(args.tabId, args.target, { force: args.force });
    await clickTarget(args.tabId, resolved, args);
    const receipt: JsonObject = { clicked: resolved.desc, at: { x: resolved.point.x, y: resolved.point.y } };
    if (resolved.disabled) {
      receipt.disabled = true;
      receipt.note = 'The control is disabled, so the click had no effect.';
    }
    if (resolved.objectId) {
      await sleep(60);
      const state = await unlessDialog(args.tabId, engine.callOn<Record<string, boolean | undefined>>(args.tabId, resolved.objectId, declaration(elementState), [], resolved.sessionId).catch(() => undefined));
      const toggles = Object.fromEntries(Object.entries(state ?? {}).filter(([, value]) => value !== undefined));
      if (Object.keys(toggles).length) receipt.state = toggles as JsonObject;
    }
    return receipt;
  }));

  handle(definition('browser_hover'), async ({ tabId, target, label }) => {
    const resolved = await engine.resolve(tabId, target, { force: true });
    const state = engine.tab(tabId);
    await engine.inputBatch(tabId, [{ method: 'Input.dispatchMouseEvent', params: { type: 'mouseMoved', x: resolved.point.x, y: resolved.point.y, button: 'none', buttons: 0 } }],
      labelFor(label, 'Hovering'));
    state.lastPointer = resolved.point;
    return { hovered: resolved.desc, at: { x: resolved.point.x, y: resolved.point.y } };
  });

  handle(definition('browser_type'), async (args) => runAction(args, async () => {
    let focusTarget: Resolved | undefined;
    let receivedBy: string | undefined;
    if (args.target !== undefined) {
      focusTarget = await engine.resolve(args.tabId, args.target);
      await clickTarget(args.tabId, focusTarget, { button: 'left', clickCount: 1, label: args.label, mark: true });
      if (focusTarget.objectId) {
        const focus = await engine.callOn<{ focused: boolean; editable: boolean; description: string; same: boolean; activeEditable: boolean; focusable: boolean }>(
          args.tabId, focusTarget.objectId,
          declaration(focusReport, focusDeps), [], focusTarget.sessionId);
        if (!focus.same) {
          if (focus.editable || focus.focusable) {
            fail('ELEMENT_NOT_ACTIONABLE', `The click on ${focusTarget.desc} left the focus on ${focus.description}, so nothing was typed. Retry is safe.`);
          }
          receivedBy = focus.description;
        } else if (!focus.focused && focus.activeEditable) {
          receivedBy = focus.description;
        }
      }
    }
    const steps: InputStep[] = [];
    if (args.clear) {
      const select = chordSteps('ControlOrMeta+a', process.platform);
      select[0].focus = { check: true };
      steps.push(...select, ...chordSteps('Backspace', process.platform));
    }
    const first = steps.length === 0;
    if (args.slowly) {
      for (const char of Array.from(args.text)) {
        const descriptor = keyDescriptor(char);
        if (!descriptor?.code && descriptor) {
          steps.push({ method: 'Input.insertText', params: { text: char } });
          continue;
        }
        if (!descriptor) { steps.push({ method: 'Input.insertText', params: { text: char } }); continue; }
        steps.push(
          { method: 'Input.dispatchKeyEvent', delayMs: 25, params: { type: 'keyDown', key: descriptor.key, code: descriptor.code, windowsVirtualKeyCode: descriptor.vk, text: descriptor.text ?? char } },
          { method: 'Input.dispatchKeyEvent', params: { type: 'keyUp', key: descriptor.key, code: descriptor.code, windowsVirtualKeyCode: descriptor.vk } },
        );
      }
    } else if (args.text) {
      steps.push({ method: 'Input.insertText', params: { text: args.text } });
    }
    if (first && steps.length && args.target !== undefined) steps[0].focus = { check: true };
    if (args.submit) steps.push(...chordSteps('Enter', process.platform));
    if (steps.length) await engine.inputBatch(args.tabId, steps, labelFor(args.label, 'Typing'), 10_000 + args.text.length * 40);
    const read = `function() {
      let element = this;
      if (!element || element.type === 'password') return undefined;
      return 'value' in element ? element.value : element.isContentEditable ? element.textContent : undefined;
    }`;
    const value = focusTarget?.objectId
      ? await engine.callOn<string | undefined>(args.tabId, focusTarget.objectId, read, [], focusTarget.sessionId).catch(() => undefined)
      : await engine.evaluate<string | undefined>(args.tabId, `(() => {
        let element = document.activeElement;
        while (element && element.shadowRoot && element.shadowRoot.activeElement) element = element.shadowRoot.activeElement;
        while (element && element.contentDocument && element.contentDocument.activeElement) element = element.contentDocument.activeElement;
        if (!element || element.type === 'password') return undefined;
        return 'value' in element ? element.value : element.isContentEditable ? element.textContent : undefined;
      })()`).catch(() => undefined);
    return { typed: Array.from(args.text).length, ...(value === undefined ? {} : { value }), ...(receivedBy ? { receivedBy } : {}) };
  }));

  handle(definition('browser_press'), async (args) => runAction(args, async () => {
    const steps: InputStep[] = [];
    for (let i = 0; i < args.repeat; i += 1) {
      try { steps.push(...chordSteps(args.keys, process.platform)); } catch (error) { fail('BAD_REQUEST', (error as Error).message); }
    }
    await engine.inputBatch(args.tabId, steps, 'Pressing keys', 10_000 + steps.length * 20);
    return { pressed: args.keys, repeat: args.repeat };
  }));

  handle(definition('browser_scroll'), async ({ tabId, target, dx, dy, label }) => {
    const text = labelFor(label, 'Scrolling');
    // A recording shows one scroll, without the pointer move before it.
    const mouse = (type: string, at: { x: number; y: number }, wheel?: object) => engine.inputBatch(tabId, [{
      method: 'Input.dispatchMouseEvent', params: { type, x: at.x, y: at.y, ...wheel, button: 'none', buttons: 0 },
    }], text, undefined, wheel !== undefined);
    const boundsAfter = (item: Resolved, frames: number) =>
      engine.callOn<string>(tabId, item.objectId!, declaration(placeAfterFrames), [frames], item.sessionId);
    let point: { x: number; y: number };
    let resolved: Resolved | undefined;
    // Like a real mouse, be over the target before the wheel turns.
    if (target !== undefined) {
      resolved = await engine.resolve(tabId, target, { force: true });
      const before = resolved.objectId && await boundsAfter(resolved, 0);
      await mouse('mouseMoved', resolved.point);
      // Hover effects can move the target.
      if (before && await boundsAfter(resolved, 2) !== before) resolved = await engine.resolve(tabId, target, { force: true });
      point = resolved.point;
    } else {
      const metrics = await engine.cdp<any>(tabId, 'Page.getLayoutMetrics');
      point = { x: metrics.cssVisualViewport.clientWidth / 2, y: metrics.cssVisualViewport.clientHeight / 2 };
      await mouse('mouseMoved', point);
    }
    const trackers: { objectId: string; sessionId?: string }[] = [];
    if (resolved?.objectId) {
      const { objectId } = await engine.callOn<{ objectId: string }>(tabId, resolved.objectId, declaration(trackScroll), [dx, dy], resolved.sessionId, false);
      trackers.push({ objectId, sessionId: resolved.sessionId });
    }
    // The wheel moves the page around an iframe that has no room left.
    if (!resolved?.objectId || resolved.inFrame) {
      trackers.push(await engine.evaluate<{ objectId: string }>(tabId,
        `(${declaration(trackScroll)}).call(document, ${[dx, dy, point.x, point.y].join(', ')})`, { byValue: false }));
    }
    const read = async (): Promise<ScrollReport | undefined> => {
      try {
        const [inner, outer] = await Promise.all(trackers.map(({ objectId, sessionId }) =>
          engine.callOn<ScrollReport & { room: boolean }>(tabId, objectId, declaration(readScroll), [], sessionId)));
        return { scrolled: inner.scrolled || (!inner.room && outer?.scrolled === true), moved: [...inner.moved, ...outer?.moved ?? []] };
      } catch (error) {
        // The scroll can make the page navigate, which ends what there is to measure.
        if (error instanceof Error && /cannot find context|could not find object|navigated or closed/i.test(error.message)) return undefined;
        throw error;
      }
    };
    await mouse('mouseWheel', point, { deltaX: dx, deltaY: dy });
    engine.tab(tabId).lastPointer = point;
    let last: ScrollReport = { scrolled: false, moved: [] };
    let stable = 0;
    const sent = performance.now();
    const deadline = sent + 3_000;
    // Without any movement yet, give the scroll time to start.
    while (performance.now() < deadline && (stable < 2 || (!last.moved.length && performance.now() - sent < 300))) {
      await sleep(40);
      const now = await read();
      if (!now) break;
      stable = JSON.stringify(now) === JSON.stringify(last) ? stable + 1 : 0;
      last = now;
    }
    for (const { objectId, sessionId } of trackers) {
      void engine.cdp(tabId, 'Runtime.releaseObject', { objectId }, sessionId).catch(() => undefined);
    }
    return { ...last, at: { x: point.x, y: point.y } };
  });

  handle(definition('browser_select'), async (args) => runAction(args, async () => {
    const resolved = await engine.resolve(args.tabId, args.target, { force: args.force });
    if (resolved.tag !== 'select') {
      fail('ELEMENT_NOT_ACTIONABLE', `${resolved.desc} is a <${resolved.tag}>, not a <select>. For a custom dropdown, click it, then click the option.`);
    }
    await engine.inputBatch(args.tabId, [{ method: 'Input.dispatchMouseEvent', params: { type: 'mouseMoved', x: resolved.point.x, y: resolved.point.y, button: 'none', buttons: 0 } }],
      labelFor(args.label, 'Selecting'));
    const wanted = Array.isArray(args.values) ? args.values : [args.values];
    const chosen = await engine.callOn<string[] | { missing: string }>(args.tabId, resolved.objectId!, declaration(function (this: HTMLSelectElement, values: string[]) {
      const options = Array.from(this.options);
      const picks: HTMLOptionElement[] = [];
      for (const value of values) {
        const option = options.find((item) => item.value === value) ?? options.find((item) => item.label === value || item.textContent?.trim() === value);
        if (!option) return { missing: value };
        picks.push(option);
      }
      for (const option of options) option.selected = picks.includes(option);
      this.dispatchEvent(new Event('input', { bubbles: true }));
      this.dispatchEvent(new Event('change', { bubbles: true }));
      return picks.map((option) => option.value);
    }), [wanted], resolved.sessionId);
    if (!Array.isArray(chosen)) fail('BAD_REQUEST', `The select has no option with value or label "${chosen.missing}".`);
    return { selected: chosen };
  }));

  handle(definition('browser_navigate'), async ({ snapshot, snapshotScope, ...args }) => {
    if ((args.url !== undefined) === (args.reload === true)) fail('BAD_REQUEST', 'Pass exactly one of url or reload.');
    if (isLocalUrl(args.url)) fail('BAD_REQUEST', LOCAL_URL_MESSAGE);
    const result = await broker.request<JsonObject>('tabs.navigate', args, Math.max(60_000, args.timeoutMs + 5_000));
    const state = engine.tab(args.tabId);
    if (typeof result.url === 'string') { state.lastUrl = result.url; }
    if (typeof result.title === 'string') state.lastTitle = result.title;
    if (!snapshot) return result;
    return new Blocks([json(result), text(await snapshotBlock(args.tabId, snapshotScope, state))]);
  });

  handle(definition('browser_capabilities'), async ({ tabId }) => {
    const capabilities = await broker.request<JsonObject>('capabilities', { tabId });
    return { ...capabilities, inputGate: true };
  });

  handle(definition('browser_drag'), async (args) => runAction(args, async () => {
    // Bringing the drop target into view can scroll the source, so the source is resolved again afterwards.
    await engine.resolve(args.tabId, args.from);
    const to = await engine.resolve(args.tabId, args.to, { force: true, dropTarget: true });
    const from = await engine.resolve(args.tabId, args.from);
    if (from.sessionId || to.sessionId) {
      fail('ELEMENT_NOT_ACTIONABLE', 'Drag events cannot reach a cross-site iframe, so this drag was not started. Use browser_evaluate or click-based controls inside that frame.');
    }
    const { pointer, native } = buildDragPaths(from.point, to.point);
    const state = engine.tab(args.tabId);
    const result = await engine.inputBatch(args.tabId, [...pointer, ...native], labelFor(args.label, 'Dragging'), 15_000);
    state.lastPointer = to.point;
    return { dragged: from.desc, to: to.desc, kind: result.kind ?? 'pointer' };
  }));

  const INLINE_LIMIT = 700_000;
  handle(definition('browser_screenshot'), async (args) => {
    const { tabId } = args;
    const state = await engine.ensureTab(tabId);
    await settle(tabId, state);
    let clip: { x: number; y: number; width: number; height: number } | undefined;
    if (args.target !== undefined) {
      const resolved = await engine.resolve(tabId, args.target, { force: true });
      clip = resolved.box;
      if (!clip || clip.width < 1 || clip.height < 1) fail('ELEMENT_NOT_ACTIONABLE', 'The element has no visible box to capture.');
    }
    const shot = await broker.request<{
      data: string; mimeType: string; scale: number; viewport: { width: number; height: number }; fullPage: boolean; clip?: { width: number; height: number };
      contentSize?: { width: number; height: number };
    }>('screenshot', {
      tabId, format: args.format, quality: args.quality, fullPage: args.fullPage, hiDpi: args.hiDpi,
      includeOverlay: args.includeOverlay, ...(clip ? { clip } : {}),
    });
    const bytes = Buffer.from(shot.data, 'base64');
    const extension = shot.mimeType.split('/')[1];
    let savedTo: string | undefined;
    if (args.path !== undefined) {
      if (!isAbsolute(args.path)) fail('BAD_REQUEST', 'Pass an absolute path for the screenshot.');
      savedTo = resolvePath(args.path);
      await checkHostPath(savedTo, 'write');
    } else if (bytes.length > INLINE_LIMIT && !args.inline) {
      const folder = join(resolveStateFolder(homedir(), process.env), 'captures');
      await mkdir(folder, { recursive: true, mode: 0o700 });
      savedTo = join(folder, `capture-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${extension}`);
    }
    if (savedTo) {
      await mkdir(dirname(savedTo), { recursive: true });
      const handle = await openFile(savedTo, args.overwrite ? 'w' : 'wx', 0o600).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'EEXIST') fail('BAD_REQUEST', `${savedTo} already exists. Pass overwrite: true to replace it.`);
        fail('BAD_REQUEST', `Could not write ${savedTo}: ${error.code ?? 'error'}.`);
      });
      try { await handle.chmod(0o600); await handle.writeFile(bytes); } finally { await handle.close(); }
    }
    const meta = {
      mimeType: shot.mimeType, scale: shot.scale, bytes: bytes.length, ...(savedTo ? { savedTo } : {}),
      viewport: shot.viewport, ...(shot.contentSize ? { contentSize: shot.contentSize } : {}),
      ...(shot.clip ? { clip: shot.clip } : {}), fullPage: shot.fullPage,
    };
    const withImage = savedTo === undefined || args.inline === true;
    return new Blocks([...(withImage ? [{ type: 'image' as const, data: shot.data, mimeType: shot.mimeType }] : []), json(meta)]);
  });

  handle(definition('browser_emulate'), async ({ tabId, reset, ...request }) => {
    const state = await engine.ensureTab(tabId);
    if (reset) {
      state.emulation = undefined;
    } else {
      try { state.emulation = mergeEmulation(state.emulation, request); } catch (error) { fail('BAD_REQUEST', (error as Error).message); }
    }
    await engine.applyEmulation(state);
    await engine.evaluate(tabId, 'new Promise((resolve) => { setTimeout(resolve, 500); requestAnimationFrame(() => requestAnimationFrame(resolve)); })', { awaitPromise: true }).catch(() => undefined);
    return { emulation: (state.emulation ?? null) as Emulation | null as unknown as JsonObject };
  });

  handle(definition('browser_intercept'), async (args) => {
    const state = await engine.ensureTab(args.tabId);
    if (args.action === 'list') return { rules: state.rules as unknown as JsonObject[] };
    if (args.action === 'add') {
      if (!args.urlPattern) fail('BAD_REQUEST', 'Pass urlPattern to add a rule.');
      const id = `rule-${++state.ruleCounter}`;
      state.rules.push({ id, urlPattern: args.urlPattern, block: args.block, status: args.status, body: args.body, contentType: args.contentType, headers: args.headers });
    } else if (args.action === 'remove') {
      const before = state.rules.length;
      state.rules = state.rules.filter((rule) => rule.id !== args.ruleId && rule.urlPattern !== args.urlPattern);
      if (state.rules.length === before) fail('BAD_REQUEST', 'No rule matches that ruleId or urlPattern.');
    } else {
      state.rules = [];
    }
    await engine.applyRules(state);
    return { rules: state.rules as unknown as JsonObject[] };
  });

  handle(definition('browser_upload'), async ({ tabId, target, files, label }) => {
    const paths: string[] = [];
    for (const file of files) {
      const resolved = await checkHostPath(file, 'read');
      const info = await stat(resolved).catch(() => undefined);
      if (!info?.isFile()) fail('BAD_REQUEST', `${file} is not a file.`);
      paths.push(resolved);
    }
    const resolved = await engine.resolve(tabId, target, { force: true });
    const isInput = await engine.callOn<boolean>(tabId, resolved.objectId!,
      'function() { return this instanceof HTMLInputElement && this.type === "file"; }', [], resolved.sessionId);
    if (isInput) {
      await engine.cdp(tabId, 'DOM.setFileInputFiles', { files: paths, objectId: resolved.objectId! }, resolved.sessionId);
      return { uploaded: paths.length, via: 'input' };
    }
    const chooserWait = new AbortController();
    const runSignal = engine.broker.runContext?.signal;
    const signal = runSignal ? AbortSignal.any([runSignal, chooserWait.signal]) : chooserWait.signal;
    try {
      await engine.cdp(tabId, 'Page.setInterceptFileChooserDialog', { enabled: true });
      const opened = engine.waitForEvent(tabId, 'Page.fileChooserOpened', 8_000, signal);
      void opened.catch(() => undefined);
      await clickTarget(tabId, resolved, { button: 'left', clickCount: 1, label: labelFor(label, 'Uploading') });
      const chooser = await opened as { backendNodeId?: number; frameId?: string };
      if (chooser.backendNodeId === undefined) fail('CDP_ERROR', 'Chrome did not say which input opened the chooser.');
      const frame = (await engine.frames(tabId)).find((item) => item.frameId === chooser.frameId);
      await engine.cdp(tabId, 'DOM.setFileInputFiles', { files: paths, backendNodeId: chooser.backendNodeId }, frame?.sessionId);
    } finally {
      chooserWait.abort();
      await engine.broker.outsideRun(() =>
        engine.cdp(tabId, 'Page.setInterceptFileChooserDialog', { enabled: false }, undefined, 2_000)).catch(() => undefined);
    }
    return { uploaded: paths.length, via: 'chooser' };
  });

  const seenDownloads = new Map<number, number>();
  handle(definition('browser_downloads'), async ({ spaceId, action, downloadId, sinceMs, timeoutMs, path, overwrite }) => {
    type Item = { id: number; filename: string; url: string; state: string; bytes: number; startedAt: number };
    const list = async () => (await broker.request<{ downloads: Item[] }>('downloads.list', { spaceId })).downloads;
    if (action === 'list') return { downloads: await list() as unknown as JsonObject[] };
    if (action === 'wait') {
      const deadline = performance.now() + timeoutMs;
      const since = Date.now() - (sinceMs ?? 15_000);
      for (;;) {
        const items = await list();
        const match = downloadId !== undefined ? items.find((item) => item.id === downloadId)
          : [...items].reverse().find((item) => item.startedAt >= since && item.id > (seenDownloads.get(spaceId) ?? -1));
        if (match && match.state !== 'in_progress') {
          seenDownloads.set(spaceId, Math.max(match.id, seenDownloads.get(spaceId) ?? -1));
          return match as unknown as JsonObject;
        }
        if (performance.now() > deadline) fail('TIMEOUT', 'No download finished in time. Use action list to see what exists.');
        await sleep(100);
      }
    }
    if (downloadId === undefined || path === undefined) fail('BAD_REQUEST', 'Pass downloadId and path to save a download.');
    const item = (await list()).find((entry) => entry.id === downloadId);
    if (!item) fail('BAD_REQUEST', `Space ${spaceId} has no download ${downloadId}.`);
    if (item.state !== 'complete') fail('BAD_REQUEST', `Download ${downloadId} is ${item.state}, not complete.`);
    if (!isAbsolute(path)) fail('BAD_REQUEST', 'Pass an absolute path.');
    const target = resolvePath(path);
    await checkHostPath(target, 'write');
    await mkdir(dirname(target), { recursive: true });
    await copyFile(item.filename, target, overwrite ? 0 : 1).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'EEXIST') fail('BAD_REQUEST', `${target} already exists. Pass overwrite: true to replace it.`);
      fail('BAD_REQUEST', `Could not save the download: ${error.code ?? 'error'}.`);
    });
    await chmod(target, 0o600);
    return { saved: target, bytes: item.bytes };
  });

  handle(definition('browser_dialog'), async ({ tabId, accept, promptText }) => {
    const state = engine.tab(tabId);
    if (!state.dialog) fail('BAD_REQUEST', 'No JavaScript dialog is open on this tab.');
    const dialog = state.dialog;
    await engine.cdp(tabId, 'Page.handleJavaScriptDialog', { accept, ...(promptText === undefined ? {} : { promptText }) });
    state.dialog = undefined;
    return { handled: dialog.type, accepted: accept };
  });

  handle(definition('browser_console'), async ({ tabId, level, sinceSeq, limit }) => {
    const state = await engine.ensureTab(tabId);
    const entries = state.console.filter((entry) => entry.seq > (sinceSeq ?? 0) && (!level || entry.level === level)).slice(-limit);
    return engine.mask({ entries: entries as unknown as JsonObject[], latestSeq: state.console.at(-1)?.seq ?? 0 });
  });

  handle(definition('browser_events'), async ({ tabId, methodPrefix, sinceSeq, limit }) => {
    const state = await engine.ensureTab(tabId);
    const events = state.events.filter((event) => event.seq > (sinceSeq ?? 0) && (!methodPrefix || event.method.startsWith(methodPrefix))).slice(-limit);
    return engine.mask({ events: events as unknown as JsonObject[], latestSeq: state.events.at(-1)?.seq ?? 0 });
  });

  const GATED = new Set([
    'Input.dispatchMouseEvent', 'Input.dispatchKeyEvent', 'Input.insertText', 'Input.dispatchTouchEvent', 'Input.imeSetComposition',
    'Input.emulateTouchFromMouseEvent', 'Input.synthesizeScrollGesture', 'Input.synthesizePinchGesture', 'Input.synthesizeTapGesture',
  ]);
  handle(definition('browser_cdp'), async ({ method, params, tabId, sessionId, ...rest }) => {
    if (method === 'Page.navigate' && isLocalUrl(params.url)) fail('BAD_REQUEST', LOCAL_URL_MESSAGE);
    if (GATED.has(method)) {
      await engine.inputBatch(tabId, [{ method: method as InputStep['method'], params: params as JsonObject, ...(sessionId ? { sessionId } : {}) }]);
      return {};
    }
    if (method === 'DOM.setFileInputFiles') {
      const files = (params as { files?: unknown }).files;
      if (!Array.isArray(files)) fail('BAD_REQUEST', 'Pass files as an array of absolute paths.');
      for (const file of files) await checkHostPath(String(file), 'read');
    }
    return engine.mask(await broker.request('cdp', { ...rest, tabId, sessionId, method, params: params as JsonObject }));
  });

  handle(definition('browser_network'), async ({ tabId, action, requestId, urlIncludes, type, status, failedOnly, includeBody, limit }) => {
    const state = await engine.ensureTab(tabId);
    if (action === 'clear') { state.net.clear(); return { cleared: true }; }
    const summarize = (record: (typeof state.net extends Map<string, infer R> ? R : never)) => ({
      requestId: record.id, method: record.method, url: record.url, type: record.type, status: record.failure ? `failed: ${record.failure}` : record.status ?? 'pending',
      ms: record.ms,
    });
    if (action === 'get') {
      const record = requestId === undefined ? undefined : state.net.get(requestId);
      if (!record) fail('BAD_REQUEST', 'No request with this requestId is in the log. Use action list first.');
      let body: unknown;
      if (includeBody && record.finishedAt !== undefined && !record.failure) {
        body = await engine.cdp(tabId, 'Network.getResponseBody', { requestId: record.id }, record.sessionId).catch(() => undefined);
      }
      return engine.mask({
        ...summarize(record), requestHeaders: record.headers ?? {}, postData: record.postData, responseHeaders: record.responseHeaders ?? {},
        mimeType: record.mimeType, ...(body === undefined ? {} : { body }),
      } as unknown as JsonObject);
    }
    const records = [...state.net.values()].filter((record) => (!urlIncludes || record.url.includes(urlIncludes))
      && (!type || record.type?.toLowerCase() === type.toLowerCase()) && (status === undefined || record.status === status)
      && (!failedOnly || record.failure !== undefined || (record.status ?? 0) >= 400)).slice(-limit);
    return engine.mask({ requests: records.map(summarize) as unknown as JsonObject[], total: state.net.size });
  });

  handle(definition('browser_frames'), async ({ tabId }) => {
    const state = await engine.ensureTab(tabId);
    const all = await engine.frames(tabId);
    const frames = await Promise.all(all.map(async (frame) => {
      let owner: string | undefined;
      let ownerElement: string | undefined;
      let name = frame.name ?? '';
      if (frame.parentId) {
        const parent = all.find((item) => item.frameId === frame.parentId);
        try {
          const found = await engine.cdp<{ backendNodeId: number }>(tabId, 'DOM.getFrameOwner', { frameId: frame.frameId }, parent?.sessionId);
          const described = await engine.cdp<any>(tabId, 'DOM.describeNode', { backendNodeId: found.backendNodeId }, parent?.sessionId);
          const attrs: string[] = described.node.attributes ?? [];
          const attr = (key: string) => { const at = attrs.indexOf(key); return at >= 0 ? attrs[at + 1] : undefined; };
          owner = `@${state.refs.allocate(parent?.sessionId ?? '', found.backendNodeId, 'iframe', '')}`;
          name = name || attr('name') || attr('id') || '';
          ownerElement = `iframe${attr('id') ? `#${attr('id')}` : ''}${attr('name') ? `[name="${attr('name')}"]` : ''}`;
        } catch { /* the frame is going away */ }
      }
      return {
        frameId: frame.frameId, ...(frame.parentId ? { parentFrameId: frame.parentId } : {}), ...(frame.sessionId ? { sessionId: frame.sessionId } : {}),
        name, url: frame.url, ...(owner ? { owner, ownerElement } : {}),
      };
    }));
    return engine.mask({ frames } as unknown as JsonObject);
  });

  handle(definition('browser_wait'), async (args) => {
    const { tabId } = args;
    const state = await engine.ensureTab(tabId);
    const started = performance.now();
    const deadline = started + args.timeoutMs;
    const control = engine.watchControl(tabId);
    const frames = () => engine.frames(tabId);
    const inFrames = async (code: string, combine: 'some' | 'every' = 'some') => {
      const results: boolean[] = [];
      for (const frame of await frames()) {
        results.push(await engine.evaluate<boolean>(tabId, code, { frameId: frame.frameId }).catch(() => false));
      }
      return combine === 'some' ? results.some(Boolean) : results.every(Boolean);
    };
    let lastQuiet = performance.now();
    const checks: [string, () => Promise<boolean>][] = [];
    if (args.selector !== undefined) {
      const selector = JSON.stringify(args.selector);
      const stateName = args.state ?? 'visible';
      checks.push([`selector ${args.selector} ${stateName}`, async () => {
        const visible = `(() => { const e = document.querySelector(${selector}); if (!e) return null; const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility === 'visible' && s.display !== 'none'; })()`;
        const all = await Promise.all((await frames()).map((frame) => engine.evaluate<boolean | null>(tabId, visible, { frameId: frame.frameId }).catch(() => null)));
        if (stateName === 'attached') return all.some((value) => value !== null);
        if (stateName === 'visible') return all.some((value) => value === true);
        return all.every((value) => value !== true);
      }]);
    }
    if (args.text !== undefined) {
      checks.push([`text "${args.text}" visible`, () => inFrames(`(document.body?.innerText ?? '').replace(/\\s+/g, ' ').includes(${JSON.stringify(args.text!.replace(/\s+/g, ' '))})`)]);
    }
    if (args.textGone !== undefined) {
      checks.push([`text "${args.textGone}" gone`, async () => !(await inFrames(`(document.body?.innerText ?? '').replace(/\\s+/g, ' ').includes(${JSON.stringify(args.textGone!.replace(/\s+/g, ' '))})`))]);
    }
    if (args.urlIncludes !== undefined) {
      checks.push([`URL includes "${args.urlIncludes}"`, async () => (await engine.pageState(tabId)).url.includes(args.urlIncludes!)]);
    }
    if (args.function !== undefined) {
      checks.push([`function ${clip(args.function, 60)}`, async () => Boolean(await engine.evaluate(tabId, `(async () => (${args.function}))()`, { awaitPromise: true }))]);
    }
    if (args.load) checks.push(['load complete', async () => (await engine.evaluate<string>(tabId, 'document.readyState')) === 'complete']);
    if (args.networkIdleMs !== undefined) {
      checks.push([`network idle ${args.networkIdleMs} ms`, async () => {
        if (engine.inFlight(state) > 0) { lastQuiet = performance.now(); return false; }
        return performance.now() - lastQuiet >= args.networkIdleMs!;
      }]);
    }
    if (args.delayMs !== undefined) checks.push([`delay ${args.delayMs} ms`, async () => performance.now() - started >= args.delayMs!]);
    if (!checks.length) fail('BAD_REQUEST', 'Pass at least one wait condition.');
    try {
      let pending: string[] = [];
      for (;;) {
        broker.runContext?.signal.throwIfAborted();
        pending = [];
        const poll = (async () => {
          for (const [name, check] of checks) if (!(await check().catch(() => false))) pending.push(name);
        })();
        await Promise.race([poll, control.failed]);
        if (!pending.length) break;
        if (performance.now() > deadline) fail('TIMEOUT', `Timed out after ${args.timeoutMs} ms; still false: ${pending.join('; ')}.`);
        await Promise.race([sleep(50), control.failed]);
      }
    } finally {
      control.dispose();
    }
    const page = await engine.pageState(tabId).catch(() => undefined);
    const result: JsonObject = { waited: Math.round(performance.now() - started), ...(page ? { url: page.url, title: page.title } : {}) };
    if (page) { state.lastUrl = page.url; state.lastTitle = page.title; }
    if (args.snapshot) return new Blocks([json(result), text(await snapshotBlock(tabId, args.snapshotScope, state))]);
    return result;
  });

}
