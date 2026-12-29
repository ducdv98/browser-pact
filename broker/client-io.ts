import type { Socket } from 'node:net';
import type { BrokerToClient } from '../shared/protocol.ts';

export const MAX_LINE_BYTES = 1024 * 1024;
export const MAX_BUFFER_BYTES = 4 * MAX_LINE_BYTES;

export function readClientLines(socket: Socket, receive: (line: Buffer) => void) {
  let parts: Buffer[] = [];
  let length = 0;
  socket.on('data', (chunk: Buffer) => {
    let start = 0;
    while (start < chunk.length && !socket.destroyed && !socket.writableEnded) {
      const newline = chunk.indexOf(0x0a, start);
      const end = newline === -1 ? chunk.length : newline;
      length += end - start;
      if (length > MAX_BUFFER_BYTES) {
        socket.destroy();
        return;
      }
      if (end > start) parts.push(chunk.subarray(start, end));
      if (newline === -1) return;
      const line = parts.length === 1 ? parts[0] : Buffer.concat(parts, length);
      parts = [];
      length = 0;
      start = end + 1;
      receive(line);
    }
  });
}

export function sendClient(socket: Socket, message: BrokerToClient) {
  let line = JSON.stringify(message);
  if (Buffer.byteLength(line) > MAX_BUFFER_BYTES) {
    if (message.t !== 'res') return;
    const error = { code: 'INTERNAL', message: 'Response exceeds 4 MiB.' };
    line = JSON.stringify({ t: 'res', id: message.id, ok: false, error });
  }
  socket.write(line + '\n');
}

/** Sends a result that may not fit one line: as JSON in pieces, then the reply that ends them. */
export function sendClientInParts(socket: Socket, id: number, result: unknown) {
  const json = JSON.stringify(result) ?? 'null';
  if (json.length <= MAX_LINE_BYTES) return sendClient(socket, { t: 'res', id, ok: true, result });
  // Escaped, and with characters of three bytes, a piece of this length still fits.
  for (let at = 0; at < json.length; at += MAX_LINE_BYTES) {
    sendClient(socket, { t: 'part', id, data: json.slice(at, at + MAX_LINE_BYTES) });
  }
  sendClient(socket, { t: 'res', id, ok: true, result: null });
}
