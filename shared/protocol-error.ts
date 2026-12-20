import type { ErrorCode, JsonObject, ProtocolError } from './protocol.ts';

export class ProtocolFailure extends Error implements ProtocolError {
  readonly code: ErrorCode;
  readonly data?: JsonObject;

  constructor({ code, message, data }: ProtocolError) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

export function protocolError(error: unknown): ProtocolError {
  if (error instanceof ProtocolFailure) {
    const { code, message, data } = error;
    return data === undefined ? { code, message } : { code, message, data };
  }
  return { code: 'INTERNAL', message: 'Unexpected browser-pact failure.' };
}
