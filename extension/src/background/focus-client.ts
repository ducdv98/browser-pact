import type { ExtensionToBroker, InputStep } from '../../../shared/protocol.ts';

const LEASE_MS = 1_000;
const WAIT_MS = 1_500;
const MAX_REFUSALS = 2;
// Chrome on Linux (since 150) gives its window the focus at each press in it, also at an Agent's.
// How long after Chrome's answer to a press that can still happen: twice the slowest of the last moves of the
// focus, because it is the window manager that takes the time, and nothing tells when it is done. Longer than
// needed would send a Person who goes to the Space themselves back to the window they left.
const RAISE_MS = 100;
const MOVES = 8;
// For the first presses, before anything is measured.
const FIRST_MOVE_MS = 150;
// How long to try to give the focus back; a press never gets more either.
const GIVE_BACK_MS = 1_000;
const POLL_MS = 5;
// The same where Chrome needs a key of the Person for it, and the longest wait between two requests then.
const GIVE_BACK_AFTER_KEY_MS = 10_000;
const KEY_POLL_MS = 250;
// A window that comes to the front under a resting mouse reports that mouse.
const RAISED_MS = 500;
// How long a window may take to get the focus for a drag, and the pointer events that follow to arrive.
const FOCUS_MS = 400;
const SETTLE_MS = 100;

type Send = (message: ExtensionToBroker) => void;

/** `sending` tells whether Chrome still has to answer it. */
interface Press {
  sending: () => boolean;
  answered?: number;
}

/** The focus that presses in Space windows can take from a window of the Person, each press once. */
interface Loan {
  to: number;
  /** The Space windows: whether their Agent still has control, and whether it still drags. */
  from: Map<number, { agentControls: () => boolean; drags: () => boolean }>;
  /** The presses that have not taken the focus yet and still can. */
  presses: Press[];
  /** While the focus is away: since when, how long after the answer to the press it went, and when to ask for it next. */
  away?: { since: number; after: number; ask: number };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A mouse press or a touch, also one that Chrome makes itself for a gesture. */
export const takesFocus = ({ method, params }: InputStep) =>
  params.type === 'mousePressed' || params.type === 'touchStart' || method.startsWith('Input.synthesize');

const focusedWindow = async () => (await chrome.windows.getAll().catch(() => [])).find((window) => window.focused)?.id;

// The extension's side of the focus guard: asks the Broker for a quiet lease before a Space window
// opens in the background, and gives the Person's window the focus back after a press took it.
export function createFocusClient(chromeVersion = Number(/Chrome\/(\d+)/.exec(navigator.userAgent)?.[1] ?? Infinity)) {
  let send: Send | undefined;
  let guard = false;
  let display: 'x11' | 'wayland' | 'other' = 'other';
  let refusedLeases = 0;
  let nextId = 0;
  const waiting = new Map<number, (ok: boolean) => void>();
  let loan: Loan | undefined;
  /**
   * Before version 161, Chrome on Wayland proves a request for the focus with the last real key or click, and mutter
   * takes only one in the window that has the focus. Chrome does not always pass such a key on to the page, so the
   * extension also asks without having seen one.
   */
  const needsKey = () => display === 'wayland' && chromeVersion < 161;
  /** Where Chrome needs a key: a loan that could not be given back in time. A key of the Person can still do it. */
  let refused: Loan | undefined;
  /** How long the focus took to move at each of the last presses; 0 if it stayed. */
  let moves = [FIRST_MOVE_MS];

  const moved = (ms: number) => { moves = [...moves, ms].slice(-MOVES); };
  const raiseMs = () => Math.min(GIVE_BACK_MS, Math.max(RAISE_MS, 2 * Math.max(...moves)));

  /** The focus is in a Space window: one press explains that, and it is used up. */
  function taken(from: Loan) {
    if (from.away) return from.away;
    const since = performance.now();
    return from.away = { since, after: since - (from.presses.shift()?.answered ?? since), ask: since };
  }

  function setRefused(lent?: Loan) {
    if (refused === lent) return;
    refused = lent;
    if (lent) chrome.windows.onFocusChanged.addListener(focusChanged);
    else chrome.windows.onFocusChanged.removeListener(focusChanged);
  }

  /** Chrome can report a window that did not get the focus, so this looks for itself. */
  async function focusChanged() {
    const lent = refused;
    const focused = await focusedWindow();
    if (lent && refused === lent && (focused === undefined || !lent.from.has(focused))) setRefused();
  }

  async function giveBack(mine: Loan) {
    let nowhere = 0;
    while (loan === mine) {
      if ([...mine.from.values()].some(({ drags }) => drags())) {
        mine.presses = [{ sending: () => false, answered: performance.now() }];
        await sleep(POLL_MS);
        continue;
      }
      const focused = await focusedWindow();
      if (loan !== mine) return;
      for (const press of mine.presses) if (!press.sending()) press.answered ??= performance.now();
      // Between two windows no window has the focus for a moment. For longer, the Person is in another program.
      nowhere = focused === undefined ? nowhere + 1 : 0;
      if (nowhere > 1) break;
      if (focused === mine.to) {
        // The time until a key came says nothing about the window manager.
        if (mine.away) moved(needsKey() ? mine.away.after : Math.max(mine.away.after, performance.now() - mine.away.since));
        mine.away = undefined;
      } else if (focused !== undefined) {
        // Another window, or a Space that the Person has taken over: they moved the focus themselves.
        if (!mine.from.get(focused)?.agentControls()) break;
        const away = taken(mine);
        // A compositor can refuse at first, so ask until it works. On Wayland Chrome sends one request after
        // the other, also when they are no longer needed. Many of them would hold up the next move of the focus
        // and undo one of the Person, so the longer it takes, the longer the waits.
        if (performance.now() >= away.ask) {
          await chrome.windows.update(mine.to, { focused: true }).catch(() => undefined);
          away.ask = performance.now() + Math.min(KEY_POLL_MS, (performance.now() - away.since) / 8);
        }
      }
      const now = performance.now();
      const last = now - raiseMs();
      mine.presses = mine.presses.filter(({ answered = now }) => {
        if (answered <= last) moved(0);
        return answered > last;
      });
      if (mine.away && mine.away.since + (needsKey() ? GIVE_BACK_AFTER_KEY_MS : GIVE_BACK_MS) < now) {
        if (needsKey()) setRefused(mine);
        break;
      }
      if (!mine.away && !mine.presses.length) break;
      await sleep(POLL_MS);
    }
    if (loan === mine) loan = undefined;
  }

  return {
    configure(features: { focusGuard: boolean; display?: 'x11' | 'wayland' | 'other' }, link: Send) {
      guard = features.focusGuard;
      display = features.display ?? 'other';
      send = link;
      refusedLeases = 0;
    },
    quietDone(id: number, ok: boolean) {
      waiting.get(id)?.(ok);
    },
    reset() {
      send = undefined;
      for (const resolve of waiting.values()) resolve(false);
    },
    /** Resolves when the window may open; a refused or slow lease only means focus may be taken. */
    async quietBeforeWindow() {
      if (!guard || !send || refusedLeases >= MAX_REFUSALS) return;
      const id = ++nextId;
      const ok = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), WAIT_MS + 500);
        waiting.set(id, (value) => { clearTimeout(timer); resolve(value); });
        send!({ t: 'quiet', id, ms: LEASE_MS, expires: Date.now() + WAIT_MS });
      });
      waiting.delete(id);
      if (ok) refusedLeases = 0;
      // Windows that open together wait for one another. That is no reason to stop asking.
      else if (!waiting.size) refusedLeases += 1;
    },
    /**
     * Notes before a press which window of the Person has the focus, and returns it if the press takes it.
     * An extension cannot see or return the focus of another program. `sending` is true from the moment this
     * resolves until Chrome has answered the press. `pressed` tells of a drag whether its button is down.
     */
    async keepFocusThroughPress(windowId: number, agentControls: () => boolean, sending: () => boolean, pressed?: () => boolean) {
      if (display === 'other') return;
      if (display !== 'x11') pressed = undefined;
      let focused = await focusedWindow();
      if (loan && focused === undefined) {
        // Between two windows no window has the focus for a moment, so only a second look tells of another program.
        await sleep(POLL_MS);
        focused = await focusedWindow();
      }
      const started = performance.now();
      let begun = false;
      const drags = () => {
        const down = pressed?.() ?? false;
        begun ||= down;
        return down || (!!pressed && !begun && performance.now() < started + GIVE_BACK_MS);
      };
      // While the focus is on its way back from an earlier press, it still belongs to the same window.
      if (loan && focused !== undefined && (focused === loan.to || loan.from.has(focused))) {
        if (focused !== loan.to) taken(loan);
        loan.from.set(windowId, { agentControls, drags });
        loan.presses.push({ sending });
      } else {
        loan = undefined;
        // This press can only move a focus that is still to be given back to one more Space.
        if (refused && focused !== undefined && refused.from.has(focused)) refused.from.set(windowId, { agentControls, drags });
        else if (focused !== undefined && focused !== windowId) {
          loan = { to: focused, from: new Map([[windowId, { agentControls, drags }]]), presses: [{ sending }] };
          void giveBack(loan);
        }
      }
      // On X11 a window that comes to the front under the pointer gets its real position. In the middle of
      // a press, that keeps Chrome from starting a native drag. So the window comes to the front before it.
      if (!pressed || focused === windowId) return;
      await chrome.windows.update(windowId, { focused: true }).catch(() => undefined);
      while (await focusedWindow() !== windowId && performance.now() < started + FOCUS_MS) await sleep(10);
      await sleep(SETTLE_MS);
    },
    /**
     * The Person typed in a Space window that the Agent has. If a press brought them there, that key lets Chrome give
     * the focus back.
     */
    keyTyped(windowId: number) {
      const lent = loan?.away ? loan : refused;
      if (!lent?.from.get(windowId)?.agentControls()) return;
      // Chrome asks on its own then, and how long that takes is measured.
      if (lent === loan && !needsKey()) return;
      const now = performance.now();
      lent.away = { since: now, after: lent.away?.after ?? 0, ask: now };
      if (lent === loan) return;
      setRefused();
      lent.presses = [];
      loan = lent;
      void giveBack(lent);
    },
    /**
     * The Person's mouse moved in a Space window. They may click there, and Chrome could take that for a reason to leave
     * the window again. So only a key asks from now on.
     */
    mouseMoved(windowId: number) {
      if (!needsKey() || !loan?.away || !loan.from.has(windowId) || performance.now() - loan.away.since < RAISED_MS) return;
      setRefused(loan);
      loan = undefined;
    },
    /**
     * The Person used the mouse on a Space window or changed who controls the Space, so they are there on purpose. What
     * they type from now on is meant for it.
     */
    personStays(windowId: number) {
      if (refused?.from.has(windowId)) setRefused();
    },
    /** For a Space window that is meant to get the focus. */
    letFocusMove() {
      loan = undefined;
      setRefused();
    },
  };
}

export const focusClient = createFocusClient();
