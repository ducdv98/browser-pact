import { createConnection } from 'node:net';
import { join } from 'node:path';
import { commandDeadlineMs, COMMAND_TIMEOUT_MESSAGE, firefoxUnavailable, HOLDER_SOCKET, writeHolder } from '../firefox/holder-wire.ts';
import { ProtocolFailure } from '../shared/protocol-error.ts';
import { readClientLines } from './client-io.ts';
import { parseMessage } from './native-io.ts';

/** `lost` is called once, when the holder cannot be reached or a session with it ends. */
export function connectFirefoxHolder(
  home: string, secret: string, lost: () => void = () => {}, event: (method: string, params: unknown) => void = () => {},
) {
  const socket = createConnection(join(home, 'run', HOLDER_SOCKET));
  const welcome = Promise.withResolvers<void>();
  const pending = new Map<number, ReturnType<typeof Promise.withResolvers<unknown>>>();
  const unavailable = () => firefoxUnavailable('The Firefox Session holder is unavailable. Close and restart Firefox.');
  void welcome.promise.catch(() => {});
  let connected = false;
  let sequence = 0;

  const handshake = setTimeout(() => socket.destroy(), 5_000);
  socket.once('connect', () => writeHolder(socket, { t: 'hello', secret }));
  socket.on('error', () => socket.destroy());
  socket.once('close', () => {
    clearTimeout(handshake);
    lost();
    welcome.reject(unavailable());
    for (const reply of pending.values()) reply.reject(unavailable());
    pending.clear();
  });
  readClientLines(socket, (line) => {
    const message = parseMessage(line);
    if (!connected && message?.t === 'welcome') {
      connected = true;
      clearTimeout(handshake);
      welcome.resolve();
    } else if (connected && message?.t === 'event' && typeof message.method === 'string') {
      event(message.method, message.params);
    } else if (connected && message?.t === 'result' && typeof message.id === 'number') {
      const reply = pending.get(message.id);
      if (message.ok === true) reply?.resolve(message.result);
      else reply?.reject(new ProtocolFailure({
        code: message.code === 'TIMEOUT' ? 'TIMEOUT' : 'INTERNAL',
        message: typeof message.error === 'string' ? message.error : 'The Firefox command failed.',
      }));
    } else {
      socket.destroy();
    }
  });

  return {
    get connected() { return connected && !socket.destroyed; },
    close: () => socket.destroy(),
    async command<Result>(method: string, params: object, canSend?: () => boolean): Promise<Result> {
      await welcome.promise;
      if (socket.destroyed) throw unavailable();
      if (canSend && !canSend()) throw new ProtocolFailure({
        code: 'TIMEOUT', message: 'The Firefox request ended before dispatch.',
      });
      const id = ++sequence;
      const reply = Promise.withResolvers<unknown>();
      const timer = setTimeout(() => reply.reject(new ProtocolFailure({
        code: 'TIMEOUT', message: COMMAND_TIMEOUT_MESSAGE,
      })), commandDeadlineMs(method, params) + 5_000);
      pending.set(id, reply);
      try {
        writeHolder(socket, { t: 'command', id, method, params });
        return await reply.promise as Result;
      } finally {
        clearTimeout(timer);
        pending.delete(id);
      }
    },
  };
}
