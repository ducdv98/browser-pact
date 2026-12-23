import type { ExtensionToBroker, InputStep } from '../../../shared/protocol.ts';

const LEASE_MS = 1_000;
const WAIT_MS = 1_500;
const MAX_REFUSALS = 2;
// Chrome on Linux (since 150) gives its window the focus at each press in it, also at an Agent's.
// How long after a press that can still happen (measured: mostly 10 to 40 ms), and how long to try to give
// the focus back. Longer would send a Person who goes to the Space themselves back to the window they left.
const RAISE_MS = 100;
const GIVE_BACK_MS = 1_000;
const POLL_MS = 5;
// How long a window may take to get the focus for a drag, and the pointer events that follow to arrive.
const FOCUS_MS = 400;
const SETTLE_MS = 100;

type Send = (message: ExtensionToBroker) => void;

/** The focus that presses in Space windows can take from a window of the Person, each press once. */
interface Loan {
  to: number;
  /** The Space windows: whether their Agent still has control, and whether it still drags. */
  from: Map<number, { agentControls: () => boolean; drags: () => boolean }>;
  /** Until when each press that has not taken the focus yet still can. */
  presses: number[];
  /** While the focus is away: until when to ask for it. */
  returnBy?: number;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A mouse press or a touch, also one that Chrome makes itself for a gesture. */
export const takesFocus = ({ method, params }: InputStep) =>
  params.type === 'mousePressed' || params.type === 'touchStart' || method.startsWith('Input.synthesize');

const focusedWindow = async () => (await chrome.windows.getAll().catch(() => [])).find((window) => window.focused)?.id;

// The extension's side of the focus guard: asks the Broker for a quiet lease before a Space window
// opens in the background, and gives the Person's window the focus back after a press took it.
export function createFocusClient() {
  let send: Send | undefined;
  let guard = false;
  let display: 'x11' | 'wayland' | 'other' = 'other';
  let refusedLeases = 0;
  let nextId = 0;
  const waiting = new Map<number, (ok: boolean) => void>();
  let loan: Loan | undefined;

  /** The focus is in a Space window: one press explains that, and it is used up. */
  function taken(from: Loan) {
    if (from.returnBy !== undefined) return;
    from.presses.shift();
    from.returnBy = performance.now() + GIVE_BACK_MS;
  }

  async function giveBack(mine: Loan) {
    let nowhere = 0;
    while (loan === mine) {
      if ([...mine.from.values()].some(({ drags }) => drags())) {
        mine.presses = [performance.now() + RAISE_MS];
        await sleep(POLL_MS);
        continue;
      }
      const focused = await focusedWindow();
      if (loan !== mine) return;
      // Between two windows no window has the focus for a moment. For longer, the Person is in another program.
      nowhere = focused === undefined ? nowhere + 1 : 0;
      if (nowhere > 1) break;
      if (focused === mine.to) {
        mine.returnBy = undefined;
      } else if (focused !== undefined) {
        // Another window, or a Space that the Person has taken over: they moved the focus themselves.
        if (!mine.from.get(focused)?.agentControls()) break;
        taken(mine);
        // A compositor can refuse at first, so ask until it works.
        await chrome.windows.update(mine.to, { focused: true }).catch(() => undefined);
      }
      const now = performance.now();
      mine.presses = mine.presses.filter((until) => until > now);
      if (mine.returnBy === undefined ? !mine.presses.length : mine.returnBy < now) break;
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
     * An extension cannot see or return the focus of another program. `pressed` tells of a drag whether
     * its button is down.
     */
    async keepFocusThroughPress(windowId: number, agentControls: () => boolean, pressed?: () => boolean) {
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
        loan.presses.push(started + RAISE_MS);
      } else {
        loan = undefined;
        if (focused !== undefined && focused !== windowId) {
          loan = { to: focused, from: new Map([[windowId, { agentControls, drags }]]), presses: [started + RAISE_MS] };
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
    /** For a Space window that is meant to get the focus. */
    letFocusMove() {
      loan = undefined;
    },
  };
}

export const focusClient = createFocusClient();
