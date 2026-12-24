import { inputBlockedMessage } from '../shared/input-blocked.ts';
import { ProtocolFailure } from '../shared/protocol-error.ts';
import type { ErrorCode, InputStep } from '../shared/protocol.ts';

/** How long the answer of an ended call waits to hear how much of its last input went out. */
const LAST_INPUT_MS = 250;
/** The answers that say that the Agent may not work on, whatever the call was doing. */
const CONTROL_CODES = new Set<ErrorCode>(['USER_IN_CONTROL', 'STOPPED', 'AGENT_PAUSED_TIMEOUT']);

export const isControlError = (error: unknown): error is ProtocolFailure =>
  error instanceof ProtocolFailure && CONTROL_CODES.has(error.code) && error.data?.paused !== true;

export const isPointerMove = ({ method, params }: InputStep) => method === 'Input.dispatchMouseEvent' && params.type === 'mouseMoved';

/** What the Agent understands as one input: a click and not its press, a key and not its release. */
function inputKind(step: InputStep) {
  const { method, params: { type } } = step;
  if (step.drag) return type === 'mousePressed' ? 'drags' : undefined;
  if (method === 'Input.insertText') return 'texts';
  if (method === 'Input.dispatchKeyEvent') return type === 'keyUp' ? undefined : 'keys';
  if (type === 'mousePressed') return 'clicks';
  return type === 'mouseWheel' ? 'wheel turns' : undefined;
}

interface SentInput { steps: InputStep[]; dispatched: number; done: Promise<unknown> }

/** One call of a tool on a page, from its start until the Agent has its answer. */
export class ToolCall {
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
    const input: SentInput = { steps, dispatched: 0, done };
    this.sent.push(input);
    return input;
  }

  /** Whether more than pointer moves went out. With `blocked`, apart from the last step, which Chrome held back. */
  private sentInput(blocked = false) {
    return this.sent.some(({ steps, dispatched }, index) => {
      const last = blocked && index === this.sent.length - 1 ? 1 : 0;
      return steps.slice(0, Math.max(0, dispatched - last)).some((step) => !isPointerMove(step));
    });
  }

  /** Corrects an error that knows only of the last input of the call: whether a retry is safe depends on all of it. */
  async corrected(error: unknown): Promise<unknown> {
    if (!(error instanceof ProtocolFailure) || this.acted) return error;
    if (error.code === 'INPUT_BLOCKED') {
      return new ProtocolFailure({ code: error.code, message: inputBlockedMessage(this.sentInput(true)), data: error.data });
    }
    if (error.code !== 'TIMEOUT' || !this.sentInput()) return error;
    const message = error.data?.dispatched === 0 ? 'The rest of the input did not go out in time.' : error.message;
    return this.told(new ProtocolFailure({ code: 'INPUT_INTERRUPTED', message, data: error.data }));
  }

  /** The error for the Agent, with what the page has already got. */
  async told(error: ProtocolFailure): Promise<ProtocolFailure> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const known = await Promise.race([
      Promise.allSettled(this.sent.map(({ done }) => done)).then(() => true),
      new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), LAST_INPUT_MS); }),
    ]);
    clearTimeout(timer);
    return new ProtocolFailure({ code: error.code, message: `${error.message} ${this.summary(known)}`, data: error.data });
  }

  private summary(known: boolean) {
    const counts = this.sent.flatMap(({ steps, dispatched }) => {
      const kinds = [...new Set(steps.map(inputKind))].filter((kind) => kind !== undefined);
      return kinds.map((kind) => {
        const count = (some: InputStep[]) => some.filter((step) => inputKind(step) === kind).length;
        return { sent: count(steps.slice(0, dispatched)), text: `${count(steps.slice(0, dispatched))} of ${count(steps)} ${kind}` };
      });
    });
    const sent = counts.some((count) => count.sent) ? `Already sent to the page: ${counts.map(({ text }) => text).join(', ')}.` : '';
    if (this.acted) return `${sent} The action is done; only its result is missing. Do not repeat it; check the page.`.trim();
    if (this.changing) return `${sent} The change of the field can have been made. Check the page before you go on.`.trim();
    if (!known) return `${sent} More of the last input can have gone out. Check the page before you go on.`.trim();
    return sent ? `${sent} Check the page before you go on.` : 'No click, key or text was sent to the page.';
  }
}
