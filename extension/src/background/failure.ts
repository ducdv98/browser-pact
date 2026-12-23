import { ERROR_CODES } from '../../../shared/protocol.ts';
import type { ErrorCode } from '../../../shared/protocol.ts';
import { ProtocolFailure } from '../../../shared/protocol-error.ts';

export function failure(code: ErrorCode, message: string) {
  return new ProtocolFailure({ code, message });
}

export function errorCode(error: unknown): ErrorCode | undefined {
  return error && typeof error === 'object' && 'code' in error ? (error as { code: ErrorCode }).code : undefined;
}

export function checkedFailure(error: unknown) {
  if (error instanceof ProtocolFailure) return error;
  if (error instanceof Error && 'code' in error && ERROR_CODES.some((code) => code === error.code)) {
    return failure(error.code as ErrorCode, error.message);
  }
  return error;
}

export function integer(value: unknown, name: string): asserts value is number {
  if (!Number.isSafeInteger(value)) throw failure('BAD_REQUEST', `Pass an integer ${name}.`);
}

export function string(value: unknown, name: string, max?: number): asserts value is string {
  if (typeof value !== 'string' || (max !== undefined && Array.from(value).length > max)) {
    throw failure('BAD_REQUEST', `Pass a valid ${name}.`);
  }
}
