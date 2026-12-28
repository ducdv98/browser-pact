import { ProtocolFailure } from '../shared/protocol-error.ts';
import { CONTROL_CODES } from '../shared/tool-call.ts';

export { CONTROL_CODES };
export type { ToolCallContext } from '../shared/tool-call.ts';

export const isControlError = (error: unknown): error is ProtocolFailure =>
  error instanceof ProtocolFailure && CONTROL_CODES.has(error.code) && error.data?.paused !== true;
