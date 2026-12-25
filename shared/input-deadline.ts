import { ProtocolFailure } from './protocol-error.ts';
import type { ErrorCode, InputStep, JsonObject } from './protocol.ts';

export const PERMIT_LIFETIME_MS = 1_500;
export const MIN_PERMIT_LEFT_MS = 100;
export const PERMIT_REASK_MS = 400;
export const PERMIT_ASK_TOTAL_MS = 3_000;

/** The queue ends an input 3 s after its deadline, and any command after 300 s. */
const MAX_INPUT_DEADLINE_MS = 297_000;

/**
 * The deadline of an input grows with what it has to do. It is there for a page or browser that hangs, so it leaves
 * a slow computer several times what a step takes on a fast one (15 to 20 ms, with the pause before each key).
 */
export const inputDeadlineMs = (steps: number, textLength = 0) =>
  Math.min(MAX_INPUT_DEADLINE_MS, 10_000 + steps * 100 + textLength * 40);

export interface InputDeadline {
  readonly expired: boolean;
  remainingMs(): number;
  expire(): void;
}

/** The deadline and its timer share this object: the timer expires it before it answers. */
export function createInputDeadline(ms: number, now: () => number = () => performance.now()): InputDeadline {
  const end = now() + ms;
  let forced = false;
  return {
    get expired() { return forced || now() >= end; },
    remainingMs() { return forced ? 0 : Math.max(0, end - now()); },
    expire() { forced = true; },
  };
}

export function permitHasTime(expiresAt: number, now: number): boolean {
  return expiresAt - now >= MIN_PERMIT_LEFT_MS;
}

/** How long to wait for an answer that has been asked for since `askedMs`, or 0 when there is no time to ask. */
export function askTimeoutMs(askedMs: number, timeoutMs: number, remainingMs: number): number {
  if (askedMs > 0 && askedMs + timeoutMs > PERMIT_ASK_TOTAL_MS) return 0;
  return Math.max(0, Math.min(timeoutMs, remainingMs));
}

/** Says that a pause held input back. The MCP server gets it only for input that has to be aimed again after Resume. */
export const inputPaused = () => new ProtocolFailure({
  code: 'USER_IN_CONTROL', message: 'The Person paused the agent.', data: { paused: true },
});
export const isInputPaused = (error: unknown): error is ProtocolFailure =>
  error instanceof ProtocolFailure && error.data?.paused === true;

export const isPointerMove = ({ method, params }: InputStep) => method === 'Input.dispatchMouseEvent' && params.type === 'mouseMoved';

export interface InputProgress {
  dispatched: number;
  confirmed: number;
  total: number;
  expired?: boolean;
  /** The release or the drop of a drag went out. */
  dragged?: boolean;
  /** Set once all input arrived and only cleanup remains. */
  receipt?: { dispatched: number; kind: 'pointer' | 'html5' };
  error?: { code: ErrorCode; message: string };
}

export type InputOutcome =
  | { ok: true }
  | { ok: false; error: { code: ErrorCode; message: string; data: JsonObject & { dispatched: number } } };

const SESSION_END: ReadonlySet<ErrorCode> = new Set(['DEBUGGER_DETACHED', 'TAB_CLOSED', 'PAGE_NAVIGATED', 'STOPPED']);

function interrupted(progress: InputProgress, cause: string) {
  return {
    code: 'INPUT_INTERRUPTED' as const,
    message: `${cause} Check the page before you retry.`,
    data: { dispatched: progress.dispatched },
  };
}

export function inputOutcome(progress: InputProgress): InputOutcome {
  const { dispatched, error } = progress;
  if (error) {
    if (dispatched > 0 && SESSION_END.has(error.code)) {
      return { ok: false, error: interrupted(progress, `The session ended (${error.code}).`) };
    }
    // TIMEOUT tells the Agent that nothing reached the page.
    if (error.code === 'TIMEOUT') {
      if (dispatched > 0) return { ok: false, error: interrupted(progress, error.message) };
      return { ok: false, error: { code: 'TIMEOUT', message: `${error.message} Nothing was dispatched. It is safe to retry.`, data: { dispatched } } };
    }
    const message = error.code === 'PAGE_NAVIGATED'
      ? `${error.message} Nothing was dispatched. Take a browser_snapshot to see the page as it is now.` : error.message;
    return { ok: false, error: { code: error.code, message, data: { dispatched } } };
  }
  if (progress.confirmed >= progress.total && dispatched >= progress.total) return { ok: true };
  if (dispatched === 0) {
    return {
      ok: false,
      error: { code: 'TIMEOUT', message: 'The input deadline passed before anything was dispatched. It is safe to retry.', data: { dispatched: 0 } },
    };
  }
  return { ok: false, error: interrupted(progress, progress.expired ? 'The input deadline passed.' : 'The input was not confirmed.') };
}
