import type { z } from 'zod';
import { inputDeadlineMs, isInputPaused } from '../shared/input-deadline.ts';
import { ProtocolFailure } from '../shared/protocol-error.ts';
import type { InputDocument, InputStep, JsonObject } from '../shared/protocol.ts';
import type { BrokerClient } from './broker-client.ts';
import { Blocks, json, text } from './blocks.ts';
import { CONTEXT_GONE, Engine, fail } from './engine.ts';
import type { Resolved, TabState } from './engine.ts';
import { chordSteps, keyDescriptor } from './keys.ts';
import { declaration, elementState, expression, fieldValue, focusDeps, focusedField, focusReport, placeAfterFrames, readScroll, trackScroll, type ScrollReport, type Toggles } from './page-scripts.ts';
import { countNavigations, forgetText, isTimeout, lookAtPage, newPage, noteLate, pageReaction, REACTION_MS, settlePage, textAppeared, TOGGLE_MS, UNSEEN, type PageReaction, type Reaction } from './page-watch.ts';
import { tools } from './tool-schemas.ts';
import { mergeEmulation } from './emulation.ts';
import type { Emulation } from './emulation.ts';
import { buildDragPaths } from '../shared/drag-paths.ts';
import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { checkHostPath } from './evaluation-file.ts';
import { saveCapture, saveHostFile } from './host-file.ts';
import { isAbsolute, resolve as resolvePath } from 'node:path';
import { isLocalUrl, LOCAL_URL_MESSAGE } from '../shared/local-url.ts';

type Register = <Schema extends z.ZodType>(
  tool: { name: string; inputSchema: Schema }, run: (args: z.output<Schema>) => Promise<unknown>,
) => void;

function definition<Name extends (typeof tools)[number]['name']>(name: Name) {
  return tools.find((tool): tool is Extract<(typeof tools)[number], { name: Name }> => tool.name === name)!;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** A wait for drawn frames ends in the page after 500 ms. This is for a page that has replaced its timers. */
const FRAME_WAIT_MS = 1_500;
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

  const spaceOfTab = (tabId: number) => engine.spaceOfTab(tabId);

  async function snapshotBlock(tabId: number, scope: 'viewport' | 'full_page', state: TabState) {
    const space = await spaceOfTab(tabId);
    if (state.dialog) return 'snapshot skipped: a JavaScript dialog is open';
    if (space?.control === 'AGENT_PAUSED') return 'snapshot skipped: the agent was paused';
    if (space && space.control !== 'AGENT_CONTROL') return 'snapshot skipped: control changed';
    try {
      await settlePage(engine, state);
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

  interface ActionReaction extends Reaction {
    /** The target in the page's own document, whose state and value the receipt gives. */
    objectId?: string;
    /** It had a checked, pressed, expanded or selected state before the action. */
    toggles?: boolean;
    readValue?: boolean;
  }
  /**
   * Sets on `reaction` what is known of its target. `page` is the document that the call was meant for: the one that was
   * there when it came. A call can wait behind another one that navigates, and then find its target in a page that the
   * Agent has not seen, so each input goes with this document as well as with that of its target.
   */
  type Perform = (state: TabState, reaction: ActionReaction, look: Look, page: InputDocument | undefined) => Promise<JsonObject>;
  /** The look at the page before the first input. After a pause that came before the input, the page is looked at again. */
  interface Look { readonly done: Promise<unknown>; again(): void }

  /** With `early`, the action starts while the page before it is still being read, and awaits `look.done` before its first input. */
  async function runAction(options: ActionOptions, perform: Perform, early = false) {
    const state = await engine.ensureTab(options.tabId);
    try {
      return await act(state, options, perform, early);
    } finally {
      if (options.waitForText) void forgetText(engine, state, options.waitForText).catch(() => undefined);
    }
  }

  async function act(state: TabState, options: ActionOptions, perform: Perform, early: boolean) {
    const { tabId } = options;
    const { topDocument } = state;
    // What the page does during a pause is not the work of this action.
    if (state.pausedAt !== undefined) await engine.resumed(state);
    let startedAt = 0;
    let { navigations, sameDocument, windowOpens } = state;
    const prepare = () => {
      const askedAt = performance.now();
      startedAt = askedAt;
      ({ windowOpens } = state);
      state.navigating = undefined;
      // What the page does from now on answers this action, not a tool that ended before it.
      if (!state.navigator?.running) state.navigator = undefined;
      const looked = Promise.all([
        lookAtPage(engine, state, options.waitForText)
          .catch(() => ({ url: state.lastUrl ?? '', title: state.lastTitle ?? '', modal: null, text: undefined })),
        spaceOfTab(tabId),
      ]).then((found) => {
        noteLate(engine, state, found[0].modal, found[1]?.tabs, askedAt);
        // Whatever has happened until now, before the first input, is not the work of this action.
        ({ navigations, sameDocument } = state);
        return found;
      });
      void looked.catch(() => undefined);
      return looked;
    };
    let prepared = prepare();
    if (!early) await prepared;
    const reaction: ActionReaction = { allowMs: REACTION_MS, fromNow: true };
    const look: Look = { get done() { return prepared; }, again() { prepared = prepare(); } };
    const result = await perform(state, reaction, look, topDocument).catch(async (error) => {
      await prepared.catch(() => undefined);
      throw error;
    });
    if (broker.toolCall) broker.toolCall.acted = true;
    const [before, spaceBefore] = await prepared;
    state.lastUrl ??= before.url;
    state.lastTitle ??= before.title;
    const tabsBefore = new Set(spaceBefore?.tabs.map((tab) => tab.tabId));
    const { objectId, toggles, readValue, allowMs, fromNow } = reaction;
    let silent = false;
    const answer = (asked: Promise<PageReaction>) => unlessDialog(tabId, asked.catch((error) => {
      silent = isTimeout(error);
      return undefined;
    }));
    const react = (how: Reaction) => answer(pageReaction(engine, state, how, before.modal !== null));
    const read = <T>(fn: typeof fieldValue | typeof elementState) => unlessDialog(tabId,
      engine.callOn<T>(tabId, objectId!, declaration(fn), [], undefined, true, 1_000).catch(() => undefined));
    let value: string | undefined;
    let shown: Toggles | undefined;
    // A page that is about to go is asked only for what the Agent typed.
    if (readValue && state.navigating !== undefined) value = await read<string>(fieldValue);

    // A JavaScript dialog freezes the page: report it and touch nothing else until it is answered.
    const askedAt = performance.now();
    let [page, spaceAfter] = await Promise.all([state.navigating === undefined ? react({ allowMs, fromNow }) : undefined, spaceOfTab(tabId)]);
    // A tab can join the Space while the page is still reacting.
    if (performance.now() - askedAt > 30) spaceAfter = await spaceOfTab(tabId);
    /** Without a sign of a change, a control that had no state has none now. */
    const readTarget = async () => {
      if (!objectId || !page) return;
      if (readValue) value ??= await read<string>(fieldValue);
      if (toggles || page.changed || allowMs) shown = await read<Toggles>(elementState) ?? shown;
    };
    await readTarget();
    const openDialog = state.dialog as TabState['dialog'];
    if (openDialog) {
      openDialog.told = true;
      const receipt: JsonObject = { ...result, dialog: { type: openDialog.type, message: openDialog.message } };
      if (options.snapshot) return new Blocks([json(receipt), text('snapshot skipped: a JavaScript dialog is open')]);
      return receipt;
    }
    // Wait up to one second for the requests the action started to finish, and for a page it asked for to begin loading.
    const limit = performance.now() + 1_000;
    if (state.navigating !== undefined) await engine.leftPage(state);
    await engine.requestsDone(state, limit - performance.now());

    const moved = () => state.navigations > navigations;
    if (options.waitForText) {
      const deadline = engine.time(state) + (options.waitTimeoutMs ?? 10_000);
      for (;;) {
        engine.goOn(state);
        const { appeared, restMs } = await textAppeared(engine, state, options.waitForText, before.text ?? (moved() ? undefined : UNSEEN),
          Math.max(1_000, Math.ceil(deadline - engine.time(state)))).catch(() => ({ appeared: false, restMs: 0 }));
        if (appeared) break;
        if (engine.time(state) > deadline) {
          fail('TIMEOUT', `The action ran, but "${options.waitForText}" did not appear within ${options.waitTimeoutMs ?? 10_000} ms. Do not repeat the action; check the page.`);
        }
        // The last look comes at the deadline.
        await sleep(Math.max(50, Math.min(restMs, deadline - engine.time(state))));
      }
    }
    const lookAgain = options.waitForText || (!silent && (!page || engine.requestedSince(state, startedAt)));
    if (lookAgain && !moved()) {
      silent = false;
      page = await react({ allowMs: REACTION_MS, fromNow: true });
      await readTarget();
    }
    // The page can also leave while it is asked.
    if (moved()) {
      silent = false;
      page = await answer(newPage(engine, state));
    }
    // What happens from here on is told with the next result.
    const seen = countNavigations(state);
    if (lookAgain || moved()) spaceAfter = await spaceOfTab(tabId);
    const receipt: JsonObject = { ...result, ...(value === undefined ? {} : { value }) };
    if (silent) {
      receipt.note = [result.note, 'The action ran, but the page has not answered since, so what it shows now is not known. Check the page before you repeat the action.']
        .filter(Boolean).join(' ');
    }
    const { requests, telemetry } = engine.requestSummary(state, startedAt);
    if (options.requests !== false && requests.length) receipt.requests = requests as unknown as JsonObject[];
    if (telemetry) receipt.telemetry = telemetry;
    if (seen.navigations > navigations) receipt.navigated = true;
    else if (seen.sameDocument > sameDocument) receipt.navigated = 'same-document';
    if (page?.modal && !before.modal) receipt.modal = page.modal as unknown as JsonObject;
    // A popup joins the Space a moment after the page opens it.
    const opened = state.windowOpens - windowOpens;
    const newTabs = () => spaceAfter?.tabs.filter((tab) => !tabsBefore.has(tab.tabId) && !engine.ownTabs.has(tab.tabId)) ?? [];
    for (let wait = 0; opened > 0 && wait < 40 && newTabs().length < opened; wait += 1) {
      await sleep(50);
      spaceAfter = await spaceOfTab(tabId);
    }
    const popups = newTabs().map((tab) => ({ tabId: tab.tabId, url: tab.url ?? '' }));
    if (popups.length) receipt.popups = popups;
    if (state.dialog) {
      state.dialog.told = true;
      receipt.dialog = { type: state.dialog.type, message: state.dialog.message };
    }
    const states = Object.entries(shown ?? {}).filter(([, on]) => on !== undefined);
    if (states.length) receipt.state = Object.fromEntries(states) as JsonObject;
    if (page) {
      if (page.url !== state.lastUrl) receipt.url = page.url;
      if (page.title !== state.lastTitle) receipt.title = page.title;
      state.lastUrl = page.url;
      state.lastTitle = page.title;
    }
    const now = performance.now();
    state.lastReceipt = {
      at: now, lookedAt: now, modal: !!page?.modal, windowOpens: state.windowOpens, requests: options.requests !== false,
      tabs: new Set(spaceAfter?.tabs.map((tab) => tab.tabId)), ...seen,
    };
    if (options.snapshot) {
      if (silent) return new Blocks([json(receipt), text('snapshot skipped: the page does not answer')]);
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

  async function clickTarget(tabId: number, resolved: Resolved, page: InputDocument | undefined, args: {
    button: 'left' | 'right' | 'middle'; clickCount: number; humanlike?: boolean; label?: string;
    /** The action that types into the target after the click. */
    typing?: string;
  }) {
    const state = engine.tab(tabId);
    const steps = stepsForClick(resolved.point, args.button, args.clickCount, args.humanlike ?? false, state.lastPointer);
    if (args.typing) steps[steps.length - 1].focus = { mark: true };
    await engine.inputBatch(tabId, steps, { label: labelFor(args.label, 'Clicking'), documents: [page, resolved.document], aimed: true, typing: args.typing });
    state.lastPointer = resolved.point;
  }

  /**
   * Finds where an input goes and sends it there. If a pause comes before the input, the page can have changed at
   * Resume, so both are done again.
   */
  async function aim<T>(state: TabState, find: () => Promise<T>, send: (found: T) => Promise<unknown>, look?: Look): Promise<T> {
    for (;;) {
      const { pauses } = state;
      try {
        const found = await find();
        if (state.pauses === pauses) {
          await send(found);
          return found;
        }
      } catch (error) {
        if (!isInputPaused(error)) throw error;
      }
      await engine.resumed(state);
      look?.again();
    }
  }

  handle(definition('browser_snapshot'), async ({ tabId, scope, maxLines, root }) => {
    const state = await engine.ensureTab(tabId);
    const { text: snapshot, page } = await engine.snapshot(tabId, { scope, maxLines, root });
    state.lastUrl = page.url;
    state.lastTitle = page.title;
    return new Blocks([text(snapshot)]);
  });

  /** A target in the page's own document can be watched, so the receipt need not allow time for what nobody sees. */
  function watchTarget(reaction: ActionReaction, { objectId, inFrame, toggles, aria, hidden }: Resolved) {
    if (!objectId || inFrame) return;
    Object.assign(reaction, {
      objectId, toggles: Object.values(toggles ?? {}).some((on) => on !== undefined),
      allowMs: hidden ? REACTION_MS : aria ? TOGGLE_MS : 0, fromNow: false,
    } satisfies ActionReaction);
  }

  /** Awaits `prepared` after a target was found. In another document something else can be at its place. */
  async function readyFor(state: TabState, prepared: Promise<unknown>) {
    const { navigations } = state;
    await prepared;
    if (state.navigations > navigations) {
      fail('PAGE_NAVIGATED', 'The page navigated before the input, so nothing was done. Take a browser_snapshot to see the new page.');
    }
  }

  handle(definition('browser_click'), async (args) => runAction(args, async (state, reaction, look, page) => {
    const resolved = await aim(state, async () => {
      const found = await engine.resolve(args.tabId, args.target, { force: args.force });
      await readyFor(state, look.done);
      return found;
    }, (found) => clickTarget(args.tabId, found, page, args), look);
    const receipt: JsonObject = { clicked: resolved.desc, at: { x: resolved.point.x, y: resolved.point.y } };
    if (resolved.disabled) {
      receipt.disabled = true;
      receipt.note = 'The control is disabled, so the click had no effect.';
    }
    watchTarget(reaction, resolved);
    if (resolved.objectId && resolved.inFrame) {
      await sleep(TOGGLE_MS);
      const shown = await unlessDialog(args.tabId, engine.callOn<Toggles>(args.tabId, resolved.objectId, declaration(elementState), [], resolved.sessionId).catch(() => undefined));
      const toggles = Object.fromEntries(Object.entries(shown ?? {}).filter(([, value]) => value !== undefined));
      if (Object.keys(toggles).length) receipt.state = toggles as JsonObject;
    }
    return receipt;
  }, true));

  handle(definition('browser_hover'), async ({ tabId, target, label }) => {
    const { topDocument: page } = await engine.ensureTab(tabId);
    const state = engine.tab(tabId);
    const resolved = await aim(state, () => engine.resolve(tabId, target, { force: true }), ({ point, document }) =>
      engine.inputBatch(tabId, [{ method: 'Input.dispatchMouseEvent', params: { type: 'mouseMoved', x: point.x, y: point.y, button: 'none', buttons: 0 } }],
        { label: labelFor(label, 'Hovering'), documents: [page, document], aimed: true }));
    state.lastPointer = resolved.point;
    return { hovered: resolved.desc, at: { x: resolved.point.x, y: resolved.point.y } };
  });

  handle(definition('browser_type'), async (args) => runAction(args, async (state, reaction, look, page) => {
    let focusTarget: Resolved | undefined;
    let receivedBy: string | undefined;
    const typing = randomUUID();
    // Once the text is in, the page can turn the field into one that shows it.
    let password = false;
    if (args.target !== undefined) {
      const { target } = args;
      focusTarget = await aim(state, async () => {
        const found = await engine.resolve(args.tabId, target);
        await readyFor(state, look.done);
        return found;
      }, (found) => clickTarget(args.tabId, found, page, { button: 'left', clickCount: 1, label: args.label, typing }), look);
      if (focusTarget.objectId) {
        const focus = await engine.callOn<{ password: boolean; focused: boolean; editable: boolean; description: string; same: boolean; activeEditable: boolean; focusable: boolean }>(
          args.tabId, focusTarget.objectId,
          declaration(focusReport, focusDeps), [], focusTarget.sessionId);
        password = focus.password || focusTarget.password === true;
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
    const focused = () => engine.evaluate<ReturnType<typeof focusedField>>(args.tabId, expression(focusedField, [], { ...focusDeps, fieldValue })).catch(() => undefined);
    const steps: InputStep[] = [];
    if (args.clear) {
      const select = chordSteps('ControlOrMeta+a', process.platform);
      select[0].focus = args.target === undefined ? { mark: true } : { check: true };
      steps.push(...select, ...chordSteps('Backspace', process.platform));
    }
    const afterClear = steps.length;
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
    if (!args.clear && steps.length && args.target !== undefined) steps[0].focus = { check: true };
    if (args.submit) steps.push(...chordSteps('Enter', process.platform));
    if (args.clear && steps.length > afterClear) steps[afterClear].focus = { check: true };
    const prepareTyping = async () => {
      await look.done;
      if (!focusTarget?.objectId) password = (await focused())?.password ?? true;
    };
    const send = async (aimed: boolean) => {
      if (!steps.length) return;
      await engine.inputBatch(args.tabId, steps, { label: labelFor(args.label, 'Typing'), deadlineMs: inputDeadlineMs(steps.length, args.text.length), documents: [page, focusTarget?.document], aimed, typing })
        .catch((error) => {
          if (!focusTarget || !(error instanceof ProtocolFailure) || error.code !== 'PAGE_NAVIGATED') throw error;
          fail('PAGE_NAVIGATED', `The page navigated after the click on ${focusTarget.desc}, so nothing was typed. Take a browser_snapshot to see the page as it is now.`);
        });
    };
    if (focusTarget) {
      await prepareTyping();
      await send(false);
    } else {
      await aim(state, prepareTyping, () => send(true), look);
    }
    const typed = Array.from(args.text).length;
    if (focusTarget?.objectId && !focusTarget.inFrame) {
      watchTarget(reaction, focusTarget);
      reaction.readValue = !password;
      return { typed, ...(receivedBy ? { receivedBy } : {}) };
    }
    const value = password ? undefined
      : focusTarget?.objectId ? await engine.callOn<string | undefined>(args.tabId, focusTarget.objectId, declaration(fieldValue), [], focusTarget.sessionId).catch(() => undefined)
        : (await focused())?.value;
    return { typed, ...(value === undefined ? {} : { value }), ...(receivedBy ? { receivedBy } : {}) };
  }, true));

  handle(definition('browser_press'), async (args) => runAction(args, async (state, _reaction, look, page) => {
    const steps: InputStep[] = [];
    for (let i = 0; i < args.repeat; i += 1) {
      try { steps.push(...chordSteps(args.keys, process.platform)); } catch (error) { fail('BAD_REQUEST', (error as Error).message); }
    }
    await aim(state, () => look.done, () =>
      engine.inputBatch(args.tabId, steps, { label: 'Pressing keys', deadlineMs: inputDeadlineMs(steps.length), documents: [page], aimed: true }), look);
    return { pressed: args.keys, repeat: args.repeat };
  }, true));

  handle(definition('browser_scroll'), async ({ tabId, target, dx, dy, label }) => {
    const { topDocument: page } = await engine.ensureTab(tabId);
    let resolved: Resolved | undefined;
    // A recording shows one scroll, without the pointer move before it.
    const mouse = (type: string, at: { x: number; y: number }, wheel?: object) => engine.inputBatch(tabId, [{
      method: 'Input.dispatchMouseEvent', params: { type, x: at.x, y: at.y, ...wheel, button: 'none', buttons: 0 },
    }], { label: labelFor(label, 'Scrolling'), record: wheel !== undefined, documents: [page, resolved?.document], aimed: true });
    const boundsAfter = (item: Resolved, frames: number) =>
      engine.callOn<string>(tabId, item.objectId!, declaration(placeAfterFrames), [frames], item.sessionId, true, FRAME_WAIT_MS);
    // Like a real mouse, be over the target before the wheel turns.
    const moveThere = async () => {
      if (target === undefined) {
        const metrics = await engine.cdp<any>(tabId, 'Page.getLayoutMetrics');
        const middle = { x: metrics.cssVisualViewport.clientWidth / 2, y: metrics.cssVisualViewport.clientHeight / 2 };
        await mouse('mouseMoved', middle);
        return middle;
      }
      resolved = await engine.resolve(tabId, target, { force: true });
      const before = resolved.objectId && await boundsAfter(resolved, 0);
      await mouse('mouseMoved', resolved.point);
      const after = before && await boundsAfter(resolved, 2).catch((error) => { if (!isTimeout(error)) throw error; });
      // Hover effects can move the target.
      if (before && after !== before) resolved = await engine.resolve(tabId, target, { force: true });
      return resolved.point;
    };
    let trackers: { objectId: string; sessionId?: string }[] = [];
    const prepare = async () => {
      const point = await moveThere();
      trackers = [];
      if (resolved?.objectId) {
        const { objectId } = await engine.callOn<{ objectId: string }>(tabId, resolved.objectId, declaration(trackScroll), [dx, dy], resolved.sessionId, false);
        trackers.push({ objectId, sessionId: resolved.sessionId });
      }
      // The wheel moves the page around an iframe that has no room left.
      if (!resolved?.objectId || resolved.inFrame) {
        trackers.push(await engine.evaluate<{ objectId: string }>(tabId,
          `(${declaration(trackScroll)}).call(document, ${[dx, dy, point.x, point.y].join(', ')})`, { byValue: false }));
      }
      return point;
    };
    const read = async (): Promise<ScrollReport | undefined> => {
      try {
        const [inner, outer] = await Promise.all(trackers.map(({ objectId, sessionId }) =>
          engine.callOn<ScrollReport & { room: boolean }>(tabId, objectId, declaration(readScroll), [], sessionId, true, FRAME_WAIT_MS)));
        return { scrolled: inner.scrolled || (!inner.room && outer?.scrolled === true), moved: [...inner.moved, ...outer?.moved ?? []] };
      } catch (error) {
        // The scroll can make the page navigate, which ends what there is to measure.
        if (error instanceof Error && CONTEXT_GONE.test(error.message)) return undefined;
        if (isTimeout(error)) fail('TIMEOUT', 'The wheel was turned, but the page did not say in time where it scrolled. Check the page before you scroll again.');
        throw error;
      }
    };
    const point = await aim(engine.tab(tabId), prepare, (at) => mouse('mouseWheel', at, { deltaX: dx, deltaY: dy }));
    if (broker.toolCall) broker.toolCall.acted = true;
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

  handle(definition('browser_select'), async (args) => runAction(args, async (state, _reaction, look, page) => {
    const resolved = await aim(state, async () => {
      await look.done;
      const found = await engine.resolve(args.tabId, args.target, { force: args.force });
      if (found.tag !== 'select') {
        fail('ELEMENT_NOT_ACTIONABLE', `${found.desc} is a <${found.tag}>, not a <select>. For a custom dropdown, click it, then click the option.`);
      }
      return found;
    }, ({ point, document }) => engine.inputBatch(args.tabId, [{ method: 'Input.dispatchMouseEvent', params: { type: 'mouseMoved', x: point.x, y: point.y, button: 'none', buttons: 0 } }],
      { label: labelFor(args.label, 'Selecting'), documents: [page, document], aimed: true }), look);
    if (broker.toolCall) broker.toolCall.changing = true;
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

  handle(definition('browser_drag'), async (args) => runAction(args, async (state, _reaction, look, page) => {
    let kind: string | undefined;
    const { from, to } = await aim(state, async () => {
      await look.done;
      // Bringing the drop target into view can scroll the source, so the source is resolved again afterwards.
      await engine.resolve(args.tabId, args.from);
      const drop = await engine.resolve(args.tabId, args.to, { force: true, dropTarget: true });
      const source = await engine.resolve(args.tabId, args.from);
      if (source.sessionId || drop.sessionId) {
        fail('ELEMENT_NOT_ACTIONABLE', 'Drag events cannot reach a cross-site iframe, so this drag was not started. Use browser_evaluate or click-based controls inside that frame.');
      }
      return { from: source, to: drop };
    }, async (found) => {
      const { pointer, native } = buildDragPaths(found.from.point, found.to.point);
      ({ kind } = await engine.inputBatch(args.tabId, [...pointer, ...native],
        { label: labelFor(args.label, 'Dragging'), deadlineMs: 15_000, documents: [page, found.from.document, found.to.document], aimed: true }));
    }, look);
    state.lastPointer = to.point;
    return { dragged: from.desc, to: to.desc, kind: kind ?? 'pointer' };
  }));

  const INLINE_LIMIT = 700_000;
  const saveFailure = (path: string) => (error: NodeJS.ErrnoException) => {
    if (error instanceof ProtocolFailure) throw error;
    if (error.code === 'EEXIST') fail('BAD_REQUEST', `${path} already exists. Pass overwrite: true to replace it.`);
    fail('BAD_REQUEST', `Could not write ${path}: ${error.code ?? 'error'}.`);
  };
  handle(definition('browser_screenshot'), async (args) => {
    const { tabId } = args;
    const state = await engine.ensureTab(tabId);
    await settlePage(engine, state);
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
      await saveHostFile(savedTo, bytes, args.overwrite).catch(saveFailure(savedTo));
    } else if (bytes.length > INLINE_LIMIT && !args.inline) {
      savedTo = await saveCapture(`capture-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${extension}`, bytes);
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
    await engine.changeSettings(state, () => {
      if (reset) return { emulation: undefined };
      try { return { emulation: mergeEmulation(state.emulation, request) }; } catch (error) { return fail('BAD_REQUEST', (error as Error).message); }
    });
    await engine.evaluate(tabId, 'new Promise((resolve) => { scheduler.postTask(resolve, { delay: 500 }); requestAnimationFrame(() => requestAnimationFrame(resolve)); })', { awaitPromise: true, deadlineMs: FRAME_WAIT_MS }).catch(() => undefined);
    return { emulation: (state.emulation ?? null) as Emulation | null as unknown as JsonObject };
  });

  handle(definition('browser_intercept'), async (args) => {
    const state = await engine.ensureTab(args.tabId);
    if (args.action === 'list') return { rules: state.rules as unknown as JsonObject[] };
    await engine.changeSettings(state, () => {
      if (args.action === 'add') {
        if (!args.urlPattern) fail('BAD_REQUEST', 'Pass urlPattern to add a rule.');
        const id = `rule-${++state.ruleCounter}`;
        return { rules: [...state.rules, { id, urlPattern: args.urlPattern, block: args.block, status: args.status, body: args.body, contentType: args.contentType, headers: args.headers }] };
      }
      if (args.action !== 'remove') return { rules: [] };
      const rules = state.rules.filter((rule) => rule.id !== args.ruleId && rule.urlPattern !== args.urlPattern);
      if (state.rules.length === rules.length) fail('BAD_REQUEST', 'No rule matches that ruleId or urlPattern.');
      return { rules };
    });
    return { rules: state.rules as unknown as JsonObject[] };
  });

  handle(definition('browser_upload'), async ({ tabId, target, files, label }) => {
    const { topDocument: page } = await engine.ensureTab(tabId);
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
      if (broker.toolCall) broker.toolCall.changing = true;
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
      await aim(engine.tab(tabId), () => engine.resolve(tabId, target, { force: true }),
        (found) => clickTarget(tabId, found, page, { button: 'left', clickCount: 1, label: labelFor(label, 'Uploading') }));
      const chooser = await opened as { backendNodeId?: number; frameId?: string };
      if (chooser.backendNodeId === undefined) fail('CDP_ERROR', 'Chrome did not say which input opened the chooser.');
      const frame = (await engine.frames(tabId)).find((item) => item.frameId === chooser.frameId);
      if (broker.toolCall) broker.toolCall.changing = true;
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
    await saveHostFile(target, { file: item.filename }, overwrite).catch(saveFailure(target));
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
      // The browser gets the places that were checked, not the links that led there.
      params = { ...params, files: await Promise.all(files.map((file) => checkHostPath(String(file), 'read'))) };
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
    const deadline = engine.time(state) + args.timeoutMs;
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
    for (;;) {
      broker.runContext?.signal.throwIfAborted();
      engine.goOn(state);
      const pending: string[] = [];
      for (const [name, check] of checks) if (!(await check().catch(() => false))) pending.push(name);
      if (!pending.length) break;
      if (engine.time(state) > deadline) fail('TIMEOUT', `Timed out after ${args.timeoutMs} ms; still false: ${pending.join('; ')}.`);
      await sleep(50);
    }
    const page = await engine.pageState(tabId).catch(() => undefined);
    const result: JsonObject = { waited: Math.round(performance.now() - started), ...(page ? { url: page.url, title: page.title } : {}) };
    if (page) { state.lastUrl = page.url; state.lastTitle = page.title; }
    if (args.snapshot) return new Blocks([json(result), text(await snapshotBlock(tabId, args.snapshotScope, state))]);
    return result;
  });

}
