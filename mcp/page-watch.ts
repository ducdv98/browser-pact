import { ProtocolFailure } from '../shared/protocol-error.ts';
import type { TabSummary } from '../shared/protocol.ts';
import type { Engine, TabState } from './engine.ts';
import { countText, elementState, expression, fieldValue, openModal } from './page-scripts.ts';
import type { Modal, Toggles } from './page-scripts.ts';
import { MAX_RECEIPT_REQUESTS } from './receipt.ts';

/** How long after an action a modal still counts as opened by it, when something shows that the page reacts. */
export const REACTION_MS = 100;
/** How long a clicked control may take to show its new ARIA state. */
const TOGGLE_MS = 60;
/** How long the DOM is unchanged before a page counts as settled, and the longest wait for that. */
const QUIET_MS = 120;
const SETTLE_LIMIT_MS = 1_500;

export interface PageLook { url: string; title: string; modal: Modal | null; count: number }
export interface Reaction {
  /** Wait the whole time, because what the action touched cannot be watched from the top document. */
  unseen?: boolean;
  /** The ARIA state of the control before the action. */
  toggles?: Toggles;
  readValue?: boolean;
}
export interface PageReaction extends Omit<PageLook, 'count'> { state?: Toggles; value?: string }

/**
 * Runs in the page and stays there as long as the document, without a trace that the page can find. It notes
 * when the DOM last changed, so a page that has been quiet needs no new wait to prove it.
 */
function watchPage(quietMs: number, settleLimitMs: number, reactionMs: number, toggleMs: number) {
  let lastChange = performance.now();
  let changes = 0;
  let seen = 0;
  let lookedAt = 0;
  let inputAt = 0;
  let wake: (() => void) | undefined;
  const ownOverlay = (node: Node) => (node as Element).localName === 'browser-pact-overlay';
  new MutationObserver((records) => {
    const page = records.some(({ type, target, addedNodes, removedNodes }) => !ownOverlay(target)
      && !(type === 'childList' && [...addedNodes, ...removedNodes].every(ownOverlay)));
    if (!page) return;
    lastChange = performance.now();
    changes += 1;
    wake?.();
  }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });

  for (const type of ['mousedown', 'mouseup', 'click', 'keydown', 'input']) {
    window.addEventListener(type, (event) => { if (event.isTrusted) inputAt = performance.now(); }, { capture: true, passive: true });
  }

  const changedOr = (ms: number) => new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    wake = () => { clearTimeout(timer); resolve(); };
  });
  const place = () => ({ url: location.href, title: document.title, modal: openModal() });
  // The observer does not see into shadow roots, and a custom element does not say whether it has a closed one.
  const hidden = (element: Element) => {
    if (element.getRootNode() !== document || element.localName.includes('-')) return true;
    for (let node: Element | null = element; node; node = node.parentElement) if (node.shadowRoot) return true;
    return false;
  };

  return {
    look(text: string | null) {
      seen = changes;
      lookedAt = performance.now();
      return { ...place(), count: text === null ? 0 : countText(text) };
    },
    async react({ unseen, toggles, readValue }: Reaction, modalBefore: boolean, element?: HTMLInputElement) {
      // Lets the tasks that the action queued run first.
      await new Promise<void>((resolve) => { setTimeout(resolve); });
      // The time the page has already had since the input counts, except after a request, which it answers only now.
      const start = inputAt > lookedAt && !unseen ? inputAt : performance.now();
      const blind = unseen || (element !== undefined && hidden(element));
      const { pressed, expanded, selected } = toggles ?? {};
      const aria = element !== undefined && (element.hasAttribute('aria-checked') || [pressed, expanded, selected].some((value) => value !== undefined));
      const sameState = () => aria && JSON.stringify(elementState.call(element)) === JSON.stringify(toggles);
      for (;;) {
        if (!modalBefore && openModal()) {
          // Its content can follow in the same drawing.
          await new Promise<void>((resolve) => { setTimeout(resolve, 50); requestAnimationFrame(() => resolve()); });
          break;
        }
        const limit = blind || changes !== seen ? reactionMs : sameState() ? toggleMs : 0;
        const left = start + limit - performance.now();
        if (left <= 0) break;
        await changedOr(left);
      }
      return { ...place(), state: element && elementState.call(element), value: readValue && element ? fieldValue.call(element) : undefined };
    },
    modal: openModal,
    /** `idleMs`: how long ago the last thing happened that can make the page change. */
    async settle(idleMs: number) {
      const start = performance.now();
      const from = start - idleMs;
      for (;;) {
        const now = performance.now();
        const left = Math.min(Math.max(lastChange, from) + quietMs, start + settleLimitMs) - now;
        if (left <= 0) return true;
        await changedOr(left);
      }
    },
  };
}

/** What a page shows once it has loaded, or has had some time to. */
async function loadedPage(limitMs: number) {
  if (document.readyState === 'loading') {
    await new Promise<void>((resolve) => {
      document.addEventListener('DOMContentLoaded', () => resolve(), { once: true });
      setTimeout(resolve, limitMs);
    });
  }
  return { url: location.href, title: document.title, modal: openModal() };
}

const GONE = /cannot find context|could not find object|navigated or closed|context was destroyed|promise was collected|same javascript world/i;

function startWatcher(engine: Engine, state: TabState) {
  state.watcher ??= engine.evaluate<{ objectId: string }>(state.tabId,
    expression(watchPage, [QUIET_MS, SETTLE_LIMIT_MS, REACTION_MS, TOGGLE_MS], { openModal, countText, elementState, fieldValue }), { byValue: false });
  return state.watcher;
}

/** Asks the watcher of the tab's document, and starts one in a document that has none. */
async function ask<T>(engine: Engine, state: TabState, method: string, args: unknown[], objectId?: string, deadlineMs?: number): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    const watcher = startWatcher(engine, state);
    try {
      const reply = await engine.cdp<any>(state.tabId, 'Runtime.callFunctionOn', {
        objectId: (await watcher).objectId, functionDeclaration: `function(...args) { return this.${method}(...args); }`,
        arguments: [...args.map((value) => ({ value: value as never })), ...(objectId ? [{ objectId }] : [])],
        returnByValue: true, awaitPromise: true,
      }, undefined, deadlineMs);
      if (reply.exceptionDetails) throw new Error(String(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text));
      return reply.result?.value as T;
    } catch (error) {
      if (state.watcher === watcher) state.watcher = undefined;
      if (attempt || !(error instanceof ProtocolFailure) || !GONE.test(error.message)) throw error;
    }
  }
}

/** Collects what the page did after the last receipt and before `askedAt`, so that the next tool result can tell it. */
export function noteLate(engine: Engine, state: TabState, modal: Modal | null, tabs: TabSummary[] | undefined, askedAt: number) {
  const { lastReceipt } = state;
  if (!lastReceipt) return;
  const late = { ...state.late };
  if (modal && !lastReceipt.modal) late.modal = modal;
  const popups = state.windowOpens > lastReceipt.windowOpens
    ? tabs?.filter(({ tabId }) => !lastReceipt.tabs.has(tabId)) ?? [] : [];
  if (popups.length) late.popups = [...late.popups ?? [], ...popups.map(({ tabId, url = '' }) => ({ tabId, url }))];
  if (lastReceipt.requests) {
    const until = Math.min(askedAt, lastReceipt.at + REACTION_MS);
    const { requests } = engine.requestSummary(state, lastReceipt.lookedAt, until);
    if (requests.length) late.requests = [...late.requests ?? [], ...requests].slice(0, MAX_RECEIPT_REQUESTS);
  }
  if (Object.keys(late).length) state.late = late;
  state.lastReceipt = askedAt - lastReceipt.at >= REACTION_MS ? undefined : {
    ...lastReceipt, lookedAt: askedAt, modal: modal !== null, tabs: new Set([...lastReceipt.tabs, ...popups.map(({ tabId }) => tabId)]),
  };
}

export const lookAtPage = (engine: Engine, state: TabState, text?: string) =>
  ask<PageLook>(engine, state, 'look', [text ?? null]);

/** For tools that are no actions: looks for what the page did after the last receipt, if none has looked late enough. */
export async function lookForMore(engine: Engine, state: TabState) {
  if (!state.lastReceipt || state.dialog) return;
  const askedAt = performance.now();
  const [modal, space] = await Promise.all([
    // A page that hangs must not hold back the tool, which may be about to close it.
    ask<Modal | null>(engine, state, 'modal', [], undefined, 1_000).catch(() => null),
    state.windowOpens > state.lastReceipt.windowOpens ? engine.spaceOfTab(state.tabId) : undefined,
  ]);
  noteLate(engine, state, modal, space?.tabs, askedAt);
}

/** Answers once the page has shown what the action did: at once if nothing suggests that more follows. */
export const pageReaction = (engine: Engine, state: TabState, how: Reaction, modalBefore: boolean, objectId?: string) =>
  ask<PageReaction>(engine, state, 'react', [how, modalBefore], objectId);

/** The page that the action went to. Its own changes say nothing about the action, so they need no wait. */
export async function newPage(engine: Engine, state: TabState): Promise<PageReaction> {
  const page = await engine.evaluate<PageReaction>(state.tabId, expression(loadedPage, [REACTION_MS], { openModal }), { awaitPromise: true });
  // Ready for the next action.
  void startWatcher(engine, state).catch(() => { state.watcher = undefined; });
  return page;
}

/** Waits until no request is in flight and the DOM has been quiet since the last change, input and request. */
export async function settlePage(engine: Engine, state: TabState) {
  await engine.requestsDone(state, SETTLE_LIMIT_MS);
  await ask(engine, state, 'settle', [Math.max(0, performance.now() - engine.lastActivity(state))]).catch(() => undefined);
}
