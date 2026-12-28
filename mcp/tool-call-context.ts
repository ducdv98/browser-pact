import { ProtocolFailure } from '../shared/protocol-error.ts';
import type { ErrorCode } from '../shared/protocol.ts';

/** The answers that say that the Agent may not work on, whatever the call was doing. */
export const CONTROL_CODES: ReadonlySet<ErrorCode> = new Set(['USER_IN_CONTROL', 'STOPPED', 'AGENT_PAUSED_TIMEOUT']);

export const isControlError = (error: unknown): error is ProtocolFailure =>
  error instanceof ProtocolFailure && CONTROL_CODES.has(error.code) && error.data?.paused !== true;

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
