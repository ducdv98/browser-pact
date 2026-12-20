import type { BrokerToExtension } from '../shared/protocol.ts';

const MAX_NATIVE_OUTPUT_BYTES = 1024 * 1024;
const MAX_NATIVE_INPUT_BYTES = 64 * 1024 * 1024;

export function jsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseMessage(bytes: Buffer): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(bytes.toString('utf8'));
    if (jsonObject(value)) return value;
  } catch {
    // Malformed JSON has no usable message envelope.
  }
}

export function readNative(
  receive: (message: Record<string, unknown>) => void,
  invalidFrame: () => void,
) {
  const input = process.stdin;
  let length: number | undefined;
  input.on('readable', () => {
    while (!input.destroyed) {
      if (length === undefined) {
        const header: Buffer | null = input.read(4);
        if (header === null) return;
        if (header.length !== 4) return invalidFrame();
        length = header.readUInt32LE();
        if (length === 0 || length > MAX_NATIVE_INPUT_BYTES) return invalidFrame();
      }
      const body: Buffer | null = input.read(length);
      if (body === null) return;
      if (body.length !== length) return invalidFrame();
      length = undefined;
      const message = parseMessage(body);
      if (message) receive(message);
    }
  });
}

export function sendNative(message: BrokerToExtension): boolean {
  const body = Buffer.from(JSON.stringify(message));
  if (body.length > MAX_NATIVE_OUTPUT_BYTES) return false;
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  process.stdout.write(Buffer.concat([header, body]));
  return true;
}
