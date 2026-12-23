import type { ExtensionToBroker, InputStep } from '../../../shared/protocol.ts';

const LEASE_MS = 1_000;
const WAIT_MS = 1_500;
const MAX_REFUSALS = 2;
// Chrome on Linux (since 151) gives its window the focus at each press in it, also at an Agent's.
// How long after a press that can still happen, and how long to try to give the focus back.
const RAISE_MS = 250;
const GIVE_BACK_MS = 1_000;
// How long a window may take to get the focus for a drag, and the pointer events that follow to arrive.
const FOCUS_MS = 400;
const SETTLE_MS = 100;

type Send = (message: ExtensionToBroker) => void;

/** The focus that presses in Space windows can take from a window of the Person. */
interface Loan {
  to: number;
  /** The Space windows: whether their Agent still has control, and whether it still drags. */
  from: Map<number, { agentControls: () => boolean; drags: () => boolean }>;
  until: number;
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

  async function giveBack(mine: Loan) {
    let taken = false;
    while (loan === mine && performance.now() < mine.until) {
      if ([...mine.from.values()].some(({ drags }) => drags())) {
        mine.until = performance.now() + RAISE_MS;
        await sleep(10);
        continue;
      }
      const focused = await focusedWindow();
      if (loan !== mine) return;
      if (focused === mine.to) {
        taken = false;
      } else if (focused !== undefined) {
        // Another window, or a Space that the Person has taken over: they moved the focus themselves.
        if (!mine.from.get(focused)?.agentControls()) break;
        // A compositor can refuse at first, so ask until it works.
        if (!taken) mine.until = performance.now() + GIVE_BACK_MS;
        taken = true;
        await chrome.windows.update(mine.to, { focused: true }).catch(() => undefined);
      }
      await sleep(10);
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
      const focused = await focusedWindow();
      const started = performance.now();
      let begun = false;
      const drags = () => {
        const down = pressed?.() ?? false;
        begun ||= down;
        return down || (!!pressed && !begun && performance.now() < started + GIVE_BACK_MS);
      };
      // While the focus is on its way back from an earlier press, it still belongs to the same window.
      if (loan && (focused === undefined || focused === loan.to || loan.from.has(focused))) {
        loan.from.set(windowId, { agentControls, drags });
        loan.until = Math.max(loan.until, started + RAISE_MS);
      } else {
        loan = undefined;
        if (focused !== undefined && focused !== windowId) {
          loan = { to: focused, from: new Map([[windowId, { agentControls, drags }]]), until: started + RAISE_MS };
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
