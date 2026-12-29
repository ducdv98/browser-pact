import { jsonObject } from '../broker/native-io.ts';

export async function openBiDi(address: URL, signal: AbortSignal, event: (method: string, params: unknown) => void = () => {}) {
  signal.throwIfAborted();
  const socket = new WebSocket(address);
  const ready = Promise.withResolvers<void>();
  const pending = new Map<number, ReturnType<typeof Promise.withResolvers<unknown>>>();
  let sequence = 0;

  function disconnected() {
    const error = new Error('Firefox closed the WebDriver BiDi connection.');
    ready.reject(error);
    for (const reply of pending.values()) reply.reject(error);
    pending.clear();
  }
  socket.addEventListener('open', () => ready.resolve(), { once: true });
  socket.addEventListener('error', disconnected);
  socket.addEventListener('close', disconnected, { once: true });
  socket.addEventListener('message', ({ data }) => {
    let message: unknown;
    try {
      message = JSON.parse(String(data));
    } catch {
      socket.close();
    }
    if (jsonObject(message) && message.type === 'event' && typeof message.method === 'string') {
      return event(message.method, message.params);
    }
    if (!jsonObject(message) || typeof message.id !== 'number') return;
    const reply = pending.get(message.id);
    if (!reply) return;
    pending.delete(message.id);
    if (message.type === 'success') reply.resolve(message.result);
    else if (message.type === 'error') reply.reject(new Error(`${message.error}: ${message.message}`));
    else reply.reject(new Error('Invalid WebDriver BiDi response.'));
  });
  const abort = () => {
    ready.reject(signal.reason);
    socket.close();
  };
  signal.addEventListener('abort', abort, { once: true });
  try {
    await ready.promise;
  } finally {
    signal.removeEventListener('abort', abort);
  }
  return {
    get connected() { return socket.readyState === WebSocket.OPEN; },
    close: () => socket.close(),
    async command(method: string, params: object, signal: AbortSignal) {
      signal.throwIfAborted();
      if (socket.readyState !== WebSocket.OPEN) throw new Error('The Firefox session was lost. Close and restart Firefox.');
      const id = ++sequence;
      const reply = Promise.withResolvers<unknown>();
      const abort = () => reply.reject(signal.reason);
      pending.set(id, reply);
      signal.addEventListener('abort', abort, { once: true });
      try {
        socket.send(JSON.stringify({ id, method, params }));
        return await reply.promise;
      } finally {
        pending.delete(id);
        signal.removeEventListener('abort', abort);
      }
    },
  };
}
