import { ProtocolFailure } from '../shared/protocol-error.ts';
import type { TabSummary } from '../shared/protocol.ts';
import { CONTEXT_GONE } from './engine.ts';
import type { Engine, NavigationCount, TabState } from './engine.ts';
import { countText, expression, openModal, stillHeld } from './page-scripts.ts';
import type { Modal, TextHolders } from './page-scripts.ts';
import { MAX_RECEIPT_REQUESTS } from './receipt.ts';

/** How long after an action a modal still counts as opened by it, when something shows that the page reacts. */
export const REACTION_MS = 100;
/** How long a clicked control may take to show its new ARIA state. */
export const TOGGLE_MS = 60;
/** How long the DOM is unchanged before a page counts as settled, and the longest wait for that. */
const QUIET_MS = 120;
const SETTLE_LIMIT_MS = 1_500;
/** Settling waits only for animations that end within this time. */
const ANIMATION_LIMIT_MS = 500;
/** How long a page may take to answer before a tool goes on without it. Settling gets this on top of its own limit. */
const ANSWER_MS = 3_000;
/**
 * After a look for a text the page is left alone for this many times as long as the look took: longer if the page only
 * changed, as input can be under way.
 */
const TEXT_REST = { asked: 4, changed: 20 };
/** How long the watcher follows old text without being asked. After Take over or a lost connection nobody can tell it to stop. */
const FOLLOW_TEXT_MS = 10_000;

export interface PagePlace { url: string; title: string; modal: Modal | null }
/** How often a text was in a document, which is known by the time it began. Without `document` it is the one that is there. */
export interface TextSeen { count: number; document?: number }
/** For a look that failed: whatever is there at the first look after the action can be old. */
export const UNSEEN: TextSeen = { count: Number.MAX_SAFE_INTEGER };
/** `restMs`: how long to leave the page alone before the next look. */
export interface TextLook { appeared: boolean; restMs: number }
export interface Reaction {
  /** How long to wait although nothing shows that the page reacts, because that could not be seen. */
  allowMs: number;
  /** Counts the time from now, not from the input. */
  fromNow?: boolean;
}
/** `changed`: the DOM changed since the look before the action. */
export interface PageReaction extends PagePlace { changed?: boolean }

/**
 * Runs in an isolated world of the page and stays there as long as the document. The page cannot find it or its
 * listeners, but it shares the numbers of timers and drawn frames with it and can clear any of them, so the watcher
 * waits with `scheduler.postTask`, which has no number. It notes when the DOM last changed, so a page that has been
 * quiet needs no new wait to prove it.
 */
function watchPage(
  quietMs: number, settleLimitMs: number, animationLimitMs: number, reactionMs: number, textRest: typeof TEXT_REST, followTextMs: number,
) {
  let lastChange = performance.now();
  let changes = 0;
  let seen = 0;
  let lookedAt = 0;
  let inputAt = 0;
  /** The text that the action waits for, and the least often that it has been in the page since the action began. */
  let wanted: string | undefined;
  let least = 0;
  /** What held the text at the last count. While it is untouched, the old text has not gone. */
  const holders: TextHolders = new Map();
  let looked = { at: 0, took: 0 };
  let followUntil = 0;
  /** The rest after which old text is looked at again. */
  let resting: Promise<void> | undefined;
  let wake: (() => void) | undefined;
  const after = (ms: number) => scheduler.postTask(() => undefined, { delay: ms });
  const measured = <T>(work: () => T) => {
    const start = performance.now();
    const result = work();
    const at = performance.now();
    looked = { at, took: at - start };
    return result;
  };
  const restMs = (times: number) => looked.at + looked.took * times - performance.now();
  const count = (text: string) => measured(() => {
    holders.clear();
    return countText(text, holders);
  });
  /** The old text can go and come again before anybody asks. */
  const followText = () => {
    if (performance.now() > followUntil) holders.clear();
    if (!least || resting || !holders.size) return;
    const rest = restMs(textRest.changed);
    if (rest > 0) {
      const own = after(rest);
      resting = own;
      void own.then(() => {
        if (resting !== own) return;
        resting = undefined;
        followText();
      });
    } else if (!measured(() => stillHeld(holders))) least = Math.min(least, count(wanted!));
  };
  const ownOverlay = (node: Node) => (node as Element).localName === 'browser-pact-overlay';
  new MutationObserver((records) => {
    const page = records.some(({ type, target, addedNodes, removedNodes }) => !ownOverlay(target)
      && !(type === 'childList' && [...addedNodes, ...removedNodes].every(ownOverlay)));
    if (!page) return;
    lastChange = performance.now();
    changes += 1;
    followText();
    wake?.();
  }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });

  for (const type of ['mousedown', 'mouseup', 'click', 'keydown', 'input']) {
    window.addEventListener(type, (event) => { if (event.isTrusted) inputAt = performance.now(); }, { capture: true, passive: true });
  }

  const changedOr = (ms: number) => Promise.race([after(ms), new Promise<void>((resolve) => { wake = resolve; })]);
  const place = () => ({ url: location.href, title: document.title, modal: openModal() });
  /** The observer sees neither into frames nor into shadow roots. A custom element does not say whether it has a closed one. */
  const unseen = () => document.querySelector('iframe, frame, object, embed') !== null
    || Array.from(document.querySelectorAll('*')).some((element) => !ownOverlay(element) && (element.shadowRoot !== null || element.localName.includes('-')));
  /** How long the animations still run that end before `until`. Those that take longer, or never end, are not waited for. */
  const animatedMs = (until: number) => {
    const now = performance.now();
    return Math.max(0, ...document.getAnimations().map(({ playState, currentTime, playbackRate, effect }) => {
      const end = Number(effect?.getComputedTiming().endTime);
      if (playState !== 'running' || typeof currentTime !== 'number' || !playbackRate) return 0;
      // The time of an animation moves on with each drawn frame, so one that is due needs another look.
      const left = Math.max(10, (playbackRate > 0 ? end - currentTime : currentTime) / Math.abs(playbackRate));
      return now + left <= until ? left : 0;
    }));
  };

  return {
    /** Chrome gives the page no `null`, so without a text it is undefined. */
    look(text?: string | null) {
      seen = changes;
      lookedAt = performance.now();
      wanted = text ?? undefined;
      least = wanted === undefined ? 0 : count(wanted);
      // The first change is looked at right away.
      looked.took = 0;
      resting = undefined;
      followUntil = performance.now() + followTextMs;
      return { ...place(), text: { count: least, document: performance.timeOrigin } };
    },
    /** Whether text has come that was not there at the look `before` the action. Another document had none of it then. */
    appeared(text: string, before?: TextSeen): TextLook {
      if (wanted !== text) {
        wanted = text;
        least = before && (before.document ?? performance.timeOrigin) === performance.timeOrigin ? before.count : 0;
      }
      followUntil = performance.now() + followTextMs;
      const found = count(text);
      const appeared = found > least;
      least = appeared ? 0 : found;
      return { appeared, restMs: Math.max(0, restMs(textRest.asked)) };
    },
    /** Ends the wait for a text. */
    forget(text: string) {
      if (wanted !== text) return;
      wanted = undefined;
      least = 0;
      holders.clear();
    },
    async react({ allowMs, fromNow }: Reaction, modalBefore: boolean) {
      // Lets the tasks that the action queued run first.
      await after(0);
      // The time the page has already had since the input counts.
      const start = inputAt > lookedAt && !fromNow ? inputAt : performance.now();
      for (;;) {
        if (!modalBefore && openModal()) {
          // Its content can follow in the same drawing.
          await Promise.race([after(50), new Promise((resolve) => { requestAnimationFrame(resolve); })]);
          break;
        }
        const left = start + (changes !== seen ? reactionMs : allowMs) - performance.now();
        if (left <= 0) break;
        await changedOr(left);
      }
      return { ...place(), changed: changes !== seen };
    },
    modal: openModal,
    /** `idleMs`: how long ago the last thing happened that can make the page change. */
    async settle(idleMs: number) {
      const start = performance.now();
      const from = unseen() ? start : start - idleMs;
      for (;;) {
        const now = performance.now();
        const quietIn = Math.max(lastChange, from) + quietMs - now;
        const left = Math.min(Math.max(quietIn, animatedMs(start + animationLimitMs)), start + settleLimitMs - now);
        if (left <= 0) return true;
        await changedOr(left);
      }
    },
  };
}

/** What a page shows once it has loaded, or has had some time to. */
async function loadedPage(limitMs: number) {
  if (document.readyState === 'loading') {
    await Promise.race([
      new Promise<void>((resolve) => { document.addEventListener('DOMContentLoaded', () => resolve(), { once: true }); }),
      scheduler.postTask(() => undefined, { delay: limitMs }),
    ]);
  }
  return { url: location.href, title: document.title, modal: openModal() };
}

/** The script that makes the watcher of a document. */
export const watcherSource = (helpers: Parameters<typeof expression>[2]) =>
  expression(watchPage, [QUIET_MS, SETTLE_LIMIT_MS, ANIMATION_LIMIT_MS, REACTION_MS, TEXT_REST, FOLLOW_TEXT_MS], helpers);

function startWatcher(engine: Engine, state: TabState) {
  state.watcher ??= (async () => {
    const { tabId } = state;
    const frameId = state.topFrameId ?? (await engine.frames(tabId))[0].frameId;
    const { executionContextId } = await engine.cdp<{ executionContextId: number }>(tabId, 'Page.createIsolatedWorld', { frameId, worldName: 'browser-pact' });
    const { result } = await engine.cdp<{ result: { objectId: string } }>(tabId, 'Runtime.evaluate', {
      contextId: executionContextId,
      expression: watcherSource({ openModal, countText, stillHeld }),
    });
    return result;
  })();
  return state.watcher;
}

/** Asks the watcher of the tab's document, and starts one in a document that has none. */
async function ask<T>(engine: Engine, state: TabState, method: string, args: unknown[], deadlineMs?: number): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    const watcher = startWatcher(engine, state);
    try {
      return await engine.callOn<T>(state.tabId, (await watcher).objectId, `function(...args) { return this.${method}(...args); }`,
        args, undefined, true, deadlineMs);
    } catch (error) {
      // One that answers late is still there.
      if (state.watcher === watcher && !isTimeout(error)) state.watcher = undefined;
      if (attempt || !(error instanceof ProtocolFailure) || !CONTEXT_GONE.test(error.message)) throw error;
    }
  }
}

export const isTimeout = (error: unknown) => error instanceof ProtocolFailure && error.code === 'TIMEOUT';

/** Notes the navigations that no result has told, and says whether another document came. */
function noteNavigation(state: TabState) {
  const { lastReceipt, byTool } = state;
  if (!lastReceipt) return false;
  const since = (kind: keyof NavigationCount) => {
    const tool = byTool[kind] - lastReceipt.byTool[kind];
    return { tool, page: state[kind] - lastReceipt[kind] - tool };
  };
  const document = since('navigations');
  const route = since('sameDocument');
  const add = (who: 'page' | 'tool', noted?: true | 'same-document') =>
    (document[who] || noted === true ? true : route[who] || noted ? 'same-document' : undefined);
  if (document.page || route.page) state.late = { ...state.late, navigated: add('page', state.late?.navigated), url: state.wentTo };
  const unclear = add('tool', state.unclear?.navigated);
  if (unclear) state.unclear = { tool: byTool.name!, navigated: unclear };
  Object.assign(lastReceipt, countNavigations(state));
  return document.page + document.tool > 0;
}

/** What a receipt has told, for the comparison with what comes later. */
export const countNavigations = ({ navigations, sameDocument, byTool }: TabState) => ({
  navigations, sameDocument, byTool: { navigations: byTool.navigations, sameDocument: byTool.sameDocument },
});

/** Collects what the page did after the last receipt and before `askedAt`, so that the next tool result can tell it. */
export function noteLate(engine: Engine, state: TabState, modal: Modal | null, tabs: TabSummary[] | undefined, askedAt: number) {
  const { lastReceipt } = state;
  if (!lastReceipt) return;
  // A modal of a new document is news, whatever the old one showed.
  const modalTold = !noteNavigation(state) && lastReceipt.modal;
  const late = { ...state.late };
  if (modal && !modalTold) late.modal = modal;
  const popups = state.windowOpens > lastReceipt.windowOpens
    ? tabs?.filter(({ tabId }) => !lastReceipt.tabs.has(tabId) && !engine.ownTabs.has(tabId)) ?? [] : [];
  if (popups.length) late.popups = [...late.popups ?? [], ...popups.map(({ tabId, url = '' }) => ({ tabId, url }))];
  if (lastReceipt.requests) {
    const until = Math.min(askedAt, lastReceipt.at + REACTION_MS);
    const { requests } = engine.requestSummary(state, lastReceipt.lookedAt, until);
    if (requests.length) late.requests = [...late.requests ?? [], ...requests].slice(0, MAX_RECEIPT_REQUESTS);
  }
  if (Object.keys(late).length) state.late = late;
  // A document that the page asked for in time can still come.
  state.lastReceipt = askedAt - lastReceipt.at >= REACTION_MS && !engine.leaving(state) ? undefined : {
    ...lastReceipt, lookedAt: askedAt, modal: modal !== null, tabs: new Set([...lastReceipt.tabs, ...popups.map(({ tabId }) => tabId)]),
  };
}

/** What came after the last receipt, to be told once. A navigation can also have come while the tool ran. */
export async function takeLate(engine: Engine, state: TabState): Promise<string[]> {
  noteNavigation(state);
  const { late, unclear } = state;
  state.late = undefined;
  state.unclear = undefined;
  const page = late?.navigated || unclear ? await loaded(engine, state, 1_000).catch(() => undefined) : undefined;
  const place = page && { url: page.url, title: page.title };
  if (place) {
    state.lastUrl = place.url;
    state.lastTitle = place.title;
  }
  const news: string[] = [];
  if (late) {
    const { navigated, url, ...rest } = late;
    // Where the page is now can be the work of a tool.
    const told = { ...(navigated ? { navigated, url, ...(place?.url === url ? { title: place?.title } : {}) } : {}), ...rest };
    news.push(`The page did more after the result of your last action: ${JSON.stringify(told)}`);
  }
  if (unclear) {
    const { tool, navigated } = unclear;
    news.push(`The page navigated after ${tool} began, because of that tool or by itself: ${JSON.stringify({ navigated, ...place })}`);
  }
  return news;
}

export const lookAtPage = (engine: Engine, state: TabState, text?: string) =>
  ask<PagePlace & { text?: TextSeen }>(engine, state, 'look', [text ?? null]);

/** Whether the text of an action has appeared since the look `before` it. */
export const textAppeared = (engine: Engine, state: TabState, text: string, before: TextSeen | undefined, deadlineMs: number) =>
  ask<TextLook>(engine, state, 'appeared', [text, before], deadlineMs);

/** Ends the wait for a text, also when the call around it has ended. A new document has none to end. */
export async function forgetText(engine: Engine, state: TabState, text: string) {
  // A dialog would hold this back, and the tools after it too.
  if (!state.watcher || state.dialog) return;
  const { objectId } = await state.watcher;
  await engine.broker.outsideRun(() =>
    engine.callOn(state.tabId, objectId, 'function(text) { this.forget(text); }', [text], undefined, true, 1_000));
}

/** For tools that are no actions: looks for what the page did after the last receipt, if none has looked late enough. */
export async function lookForMore(engine: Engine, state: TabState) {
  if (!state.lastReceipt || state.dialog) return;
  const askedAt = performance.now();
  const [modal, space] = await Promise.all([
    // A page that hangs must not hold back the tool, which may be about to close it.
    ask<Modal | null>(engine, state, 'modal', [], 1_000).catch(() => undefined),
    state.windowOpens > state.lastReceipt.windowOpens ? engine.spaceOfTab(state.tabId) : undefined,
  ]);
  if (modal !== undefined) noteLate(engine, state, modal, space?.tabs, askedAt);
}

/** Answers once the page has shown what the action did: at once if nothing suggests that more follows. */
export const pageReaction = (engine: Engine, state: TabState, how: Reaction, modalBefore: boolean) =>
  ask<PageReaction>(engine, state, 'react', [how, modalBefore], ANSWER_MS);

const loaded = (engine: Engine, state: TabState, deadlineMs: number) =>
  engine.evaluate<PagePlace>(state.tabId, expression(loadedPage, [REACTION_MS], { openModal }), { awaitPromise: true, deadlineMs });

/** The page that the action went to. Its own changes say nothing about the action, so they need no wait. */
export async function newPage(engine: Engine, state: TabState): Promise<PageReaction> {
  const page = await loaded(engine, state, ANSWER_MS);
  // Ready for the next action.
  void startWatcher(engine, state).catch(() => { state.watcher = undefined; });
  return page;
}

/** Waits until no request is in flight, the DOM has been quiet since the last change, input and request, and short animations are over. */
export async function settlePage(engine: Engine, state: TabState) {
  await engine.requestsDone(state, SETTLE_LIMIT_MS);
  await ask(engine, state, 'settle', [Math.max(0, performance.now() - engine.lastActivity(state))], SETTLE_LIMIT_MS + ANSWER_MS).catch(() => undefined);
}
