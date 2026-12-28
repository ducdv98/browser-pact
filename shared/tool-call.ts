import { inputBlockedMessage } from './input-blocked.ts';
import { isPointerMove } from './input-deadline.ts';
import { ProtocolFailure } from './protocol-error.ts';
import type { ErrorCode, InputStep } from './protocol.ts';

/** The answers that say that the Agent may not work on, whatever the call was doing. */
export const CONTROL_CODES: ReadonlySet<ErrorCode> = new Set(['USER_IN_CONTROL', 'STOPPED', 'AGENT_PAUSED_TIMEOUT']);

/** The part of a driver's tool call used by the broker and shared tool handlers. */
export interface ToolCallContext {
  readonly startedAt: number;
  /** Set once the call can send nothing more to the browser. */
  readonly error?: ProtocolFailure;
  /** Rejects when the call has to end. */
  readonly ended: Promise<never>;
  /** The action is done and its receipt is pending. */
  acted: boolean;
  /** The page or a field may have changed without a recorded input. */
  changing: boolean;
  end(error: ProtocolFailure): void;
}

/** How long the answer of an ended call waits to hear how much of its last input went out. */
const LAST_INPUT_MS = 1_000;
/** Ends that come from outside the call, at any moment of it. Their own words say nothing of what the call did. */
const OUTSIDE_CODES = new Set<ErrorCode>([
  ...CONTROL_CODES, 'TAB_CLOSED', 'SPACE_CLOSED', 'TAB_NOT_IN_SPACE', 'DEBUGGER_DETACHED', 'EXTENSION_NOT_CONNECTED',
]);

interface SentInput {
  steps: InputStep[];
  /** Undefined while nobody has said how many steps went out. */
  dispatched?: number;
  /** The release or the drop of a drag went out. Chrome's own drag skips steps, so their number does not tell. */
  dragged?: boolean;
  done: Promise<unknown>;
}

/** What the Agent understands as one input: a click or a drag once the button is released, a key once it is down. */
function countInput({ steps, dispatched = 0, dragged }: SentInput) {
  const sent = steps.slice(0, dispatched);
  const count = (matches: (step: InputStep) => boolean) => ({ sent: sent.filter(matches).length, total: steps.filter(matches).length });
  const mouse = (type: string) => count(({ method, params }) => method === 'Input.dispatchMouseEvent' && params.type === type);
  const pressed = mouse('mousePressed');
  if (steps.some((step) => step.drag)) {
    return [{ kind: 'drags', sent: dragged ? 1 : 0, total: 1, begun: pressed.sent > 0 && !dragged }];
  }
  const { sent: clicked } = mouse('mouseReleased');
  return [
    { kind: 'clicks', sent: clicked, total: pressed.total, begun: pressed.sent > clicked },
    { kind: 'wheel turns', ...mouse('mouseWheel'), begun: false },
    { kind: 'keys', ...count(({ method, params }) => method === 'Input.dispatchKeyEvent' && params.type !== 'keyUp'), begun: false },
    { kind: 'texts', ...count(({ method }) => method === 'Input.insertText'), begun: false },
  ].filter(({ total }) => total > 0);
}

/** One call of a tool on a page, from its start until the Agent has its answer. */
export class ToolCall implements ToolCallContext {
  readonly startedAt = performance.now();
  /** Set once the call may not go on. Nothing that it still does reaches the browser then. */
  error?: ProtocolFailure;
  /** The action is done; only its receipt is missing. */
  acted = false;
  /** The page or its field is being changed without input, so nobody knows whether that is done when the call ends. */
  changing = false;
  private readonly sent: SentInput[] = [];
  private readonly ending = Promise.withResolvers<never>();

  constructor() { this.ending.promise.catch(() => undefined); }

  /** Rejects when the call has to end. */
  get ended() { return this.ending.promise; }

  end(error: ProtocolFailure) {
    if (this.error) return;
    this.error = error;
    this.ending.reject(error);
  }

  input(steps: InputStep[], done: Promise<unknown>) {
    const input: SentInput = { steps, done };
    this.sent.push(input);
    return input;
  }

  /** For input that only moved the pointer before a pause, and is aimed again. */
  forget(input: SentInput) {
    this.sent.splice(this.sent.indexOf(input), 1);
  }

  /**
   * The error for the Agent, with what the page has got from the whole call. An error of the input knows only of the
   * last burst, and whether a retry is safe depends on all of them.
   */
  async told(error: unknown): Promise<unknown> {
    // That one says itself that the action ran.
    if (!(error instanceof ProtocolFailure) || (this.acted && error.code === 'TIMEOUT' && !error.data?.noReply)) return error;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const answered = await Promise.race([
      Promise.allSettled(this.sent.map(({ done }) => done)).then(() => true),
      new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), LAST_INPUT_MS); }),
    ]);
    clearTimeout(timer);
    // A lost connection ends an input without a count.
    const known = answered && this.sent.every(({ dispatched }) => dispatched !== undefined);
    let { code, message } = error;
    const { data } = error;
    // Chrome held the last step back.
    const blocked = code === 'INPUT_BLOCKED' ? this.sent.at(-1) : undefined;
    const inputs = this.sent.map((input) => (input === blocked ? { ...input, dispatched: Math.max(0, (input.dispatched ?? 0) - 1) } : input));
    const some = inputs.some(({ steps, dispatched = 0 }) => steps.slice(0, dispatched).some((step) => !isPointerMove(step)));
    if (blocked) message = inputBlockedMessage(some);
    if (code === 'TIMEOUT' && some) {
      code = 'INPUT_INTERRUPTED';
      if (data?.dispatched === 0) message = 'The rest of the input did not go out in time.';
    }
    const outside = OUTSIDE_CODES.has(code);
    if (!some && !outside) return blocked ? new ProtocolFailure({ code, message, data }) : error;
    const words = [message];
    if (some) {
      const counts = inputs.flatMap(countInput).map(({ kind, sent, total, begun }) =>
        `${sent} of ${total} ${kind}${begun ? ' (1 begun, not finished)' : ''}`);
      words.push(`Already sent to the page: ${counts.join(', ')}.`);
    }
    if (this.acted) words.push('The action is done; only its result is missing. Do not repeat it; check the page.');
    else if (outside && this.changing) words.push('The change of the field can have been made. Check the page before you go on.');
    else if (!known) words.push('More of the last input can have gone out. Check the page before you go on.');
    else if (!some) words.push('No click, key or text was sent to the page.');
    else if (!/check the page/i.test(message)) words.push('Check the page before you go on.');
    return new ProtocolFailure({ code, message: words.join(' '), data });
  }
}
