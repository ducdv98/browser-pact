import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createConnection } from 'node:net';
import type { Server, Socket } from 'node:net';
import type { Readable, Writable } from 'node:stream';
import type { TestContext } from 'node:test';

export type Message = Record<string, unknown>;

export function temporaryHome(t: TestContext) {
  // Keep Unix socket paths short even when macOS chooses a long TMPDIR.
  const home = mkdtempSync('/tmp/bp-');
  const cleanups: Array<() => void | Promise<void>> = [];
  t.after(async () => {
    try {
      const failures: unknown[] = [];
      for (const cleanup of cleanups.reverse()) {
        try {
          await cleanup();
        } catch (error) {
          failures.push(error);
        }
      }
      if (failures.length) throw new AggregateError(failures, 'Broker test cleanup failed');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
  return {
    home,
    defer(cleanup: () => void | Promise<void>) { cleanups.push(cleanup); },
  };
}

export async function within<T>(
  operation: Promise<T>,
  description: string,
  ms = 2000,
  timeoutMessage = () => `Timed out waiting for ${description}`,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(timeoutMessage())), ms);
  });
  try {
    return await Promise.race([operation, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

export async function listen(server: Server, path: string) {
  const listening = once(server, 'listening');
  server.listen(path);
  await within(listening, 'fake broker listening');
}

async function* lines(socket: Socket): AsyncGenerator<Message> {
  let pending = '';
  socket.setEncoding('utf8');
  for await (const chunk of socket) {
    pending += chunk;
    let newline = pending.indexOf('\n');
    while (newline !== -1) {
      const line = pending.slice(0, newline);
      pending = pending.slice(newline + 1);
      yield JSON.parse(line) as Message;
      newline = pending.indexOf('\n');
    }
  }
  assert.equal(pending, '', 'socket closed with an incomplete JSON line');
}

async function* nativeFrames(output: Readable): AsyncGenerator<Message> {
  let pending = Buffer.alloc(0);
  for await (const chunk of output.iterator({ destroyOnReturn: false })) {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 4) {
      const size = pending.readUInt32LE(0);
      assert.ok(size > 0 && size <= 1024 * 1024, 'invalid native message size');
      if (pending.length < 4 + size) break;
      const frame = pending.toString('utf8', 4, size + 4);
      pending = pending.subarray(size + 4);
      yield JSON.parse(frame) as Message;
    }
  }
  assert.equal(pending.length, 0, 'broker stdout closed with an incomplete native frame');
}

async function receive(messages: AsyncGenerator<Message>, type?: string, ms?: number): Promise<Message> {
  return within((async () => {
    for (;;) {
      const message = await messages.next();
      assert.equal(message.done, false, `wire closed while waiting for ${type ?? 'a message'}`);
      if (type === undefined || message.value.t === type) return message.value;
    }
  })(), `wire message ${type ?? ''}`.trim(), ms);
}

export function nativePeer(output: Readable, input: Writable) {
  const messages = nativeFrames(output);
  // Drain unread native messages at shutdown so the child can emit close.
  input.once('finish', () => {
    void messages.return(undefined).then(() => output.resume());
  });
  // A broker can exit while stdin still has a write queued.
  let writeError: Error | undefined;
  input.on('error', (error: Error) => { writeError = error; });
  return {
    send(message: Message) {
      if (writeError) throw writeError;
      const body = Buffer.from(JSON.stringify(message));
      const length = Buffer.alloc(4);
      length.writeUInt32LE(body.length);
      input.write(Buffer.concat([length, body]));
    },
    receive: (type?: string) => receive(messages, type),
  };
}

export function jsonLines(socket: Socket) {
  const messages = lines(socket);
  const closed = new Promise<void>((resolve) => socket.once('close', () => resolve()));
  let socketError: Error | undefined;
  socket.on('error', (error: Error) => { socketError = error; });
  return {
    closed,
    isClosed: () => socket.destroyed,
    destroy() { socket.destroy(); },
    send(message: Message) {
      if (socketError) throw socketError;
      socket.write(JSON.stringify(message) + '\n');
    },
    async write(chunk: string) {
      await within(new Promise<void>((resolve, reject) => socket.write(chunk, (error) => {
        if (error) reject(error);
        else resolve();
      })), 'socket write');
    },
    receive: (type?: string, ms?: number) => receive(messages, type, ms),
  };
}

export type Peer = ReturnType<typeof jsonLines>;

export async function connectPeer(state: ReturnType<typeof temporaryHome>, path: string) {
  const socket = createConnection(path);
  const peer = jsonLines(socket);
  try {
    await within(once(socket, 'connect'), 'connecting to broker');
  } catch (error) {
    socket.destroy();
    throw error;
  }
  state.defer(peer.destroy);
  return peer;
}
