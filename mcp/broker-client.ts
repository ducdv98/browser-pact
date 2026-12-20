import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import type { Socket } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readClientLines } from '../broker/client-io.ts';
import { PAUSE_TIMEOUT_MS } from '../shared/executor.ts';
import { resolveStateFolder } from '../shared/identity.ts';
import { ProtocolFailure } from '../shared/protocol-error.ts';
import { PROTOCOL_VERSION } from '../shared/protocol.ts';
import type {
  AgentEvent, BrokerToClient, Hello, Operation, OperationArgs, Welcome,
} from '../shared/protocol.ts';

const agentKey = randomBytes(12).toString('base64url');
const reconnectSecret = randomBytes(32).toString('base64url');
const unavailable = {
  code: 'EXTENSION_NOT_CONNECTED',
  message: 'The extension is not connected.',
} as const;
const pausable = new Set<Operation>([
  'spaces.close', 'spaces.rename', 'spaces.switch', 'tabs.list', 'tabs.create',
  'tabs.close', 'tabs.adopt', 'tabs.activate', 'tabs.navigate', 'cdp', 'capabilities',
]);

interface Pending {
  finish: (result: unknown, error?: Error) => void;
}

interface Connection {
  socket: Socket;
  ready: Promise<Welcome>;
  pending: Map<number, Pending>;
  welcome?: Welcome;
}

export class BrokerClient extends EventEmitter<{ event: [AgentEvent] }> {
  private readonly home = resolveStateFolder(homedir(), process.env);
  private readonly agentName = process.env.BROWSER_PACT_AGENT_NAME ?? `claude-code-${process.pid}`;
  private connection?: Connection;
  private nextId = 0;

  get browser() {
    return this.connection?.welcome?.browser ?? { key: 'unknown' as const };
  }

  request<Result = unknown, Op extends Operation = Operation>(
    op: Op, args: OperationArgs[Op] & { runId?: string }, timeoutMs = 60_000,
  ): Promise<Result> {
    if (this.connection?.socket.destroyed) this.connectionLost(this.connection);
    const connection = this.connection ?? this.connect();
    const id = ++this.nextId;
    const replyBudget = timeoutMs + (pausable.has(op) ? PAUSE_TIMEOUT_MS : 0);
    return new Promise((resolve, reject) => {
      const finish = (result: unknown, error?: Error) => {
        clearTimeout(timer);
        connection.pending.delete(id);
        if (error) reject(error);
        else resolve(result as Result);
      };
      const timer = setTimeout(() => finish(undefined, new ProtocolFailure({
        code: 'TIMEOUT',
        message: 'The Broker did not reply before the deadline.',
        data: { noReply: true },
      })), replyBudget);
      connection.pending.set(id, { finish });
      void connection.ready.then(() => {
        if (!connection.pending.has(id)) return;
        try {
          connection.socket.write(JSON.stringify({ t: 'req', id, op, args }) + '\n');
        } catch {
          finish(undefined, new ProtocolFailure({ code: 'BAD_REQUEST', message: 'Invalid request.' }));
        }
      }, (error: Error) => {
        if (connection.pending.has(id)) finish(undefined, error);
      });
    });
  }

  close(): void {
    this.connection?.socket.destroy();
  }

  private connectionLost(connection: Connection) {
    if (this.connection !== connection) return;
    this.connection = undefined;
    this.emit('event', { type: 'extension', connected: false });
  }

  private connect(): Connection {
    const socket = createConnection(join(this.home, 'run', 'broker.sock'));
    const { promise: ready, resolve, reject } = Promise.withResolvers<Welcome>();
    const connection: Connection = { socket, ready, pending: new Map() };
    this.connection = connection;

    const handshakeDeadline = setTimeout(() => socket.destroy(), 5_000);
    socket.once('connect', async () => {
      let token: string;
      try {
        token = (await readFile(join(this.home, 'token'), 'utf8')).trim();
      } catch {
        token = '';
      }
      if (socket.destroyed) return;
      const hello: Hello = {
        t: 'hello', protocol: PROTOCOL_VERSION, token, agentKey, agentName: this.agentName, reconnectSecret,
      };
      socket.write(JSON.stringify(hello) + '\n');
    });
    socket.on('error', () => socket.destroy());
    socket.once('close', () => {
      clearTimeout(handshakeDeadline);
      const error = new ProtocolFailure(unavailable);
      reject(error);
      for (const { finish } of connection.pending.values()) finish(undefined, error);
      this.connectionLost(connection);
    });
    readClientLines(socket, (line) => {
      if (this.connection !== connection) return;
      let message: BrokerToClient;
      try {
        message = JSON.parse(line.toString('utf8'));
        if (!message || typeof message !== 'object') throw new Error('Invalid Broker message.');
      } catch {
        socket.destroy();
        return;
      }
      if (message.t === 'bye') {
        const error = new ProtocolFailure(message.error);
        reject(error);
        for (const { finish } of connection.pending.values()) finish(undefined, error);
        socket.destroy();
      } else if (!connection.welcome) {
        if (message.t !== 'welcome') return socket.destroy();
        clearTimeout(handshakeDeadline);
        connection.welcome = message;
        resolve(message);
        this.emit('event', { type: 'extension', connected: message.extensionReady });
      } else if (message.t === 'evt') {
        this.emit('event', message.event);
      } else if (message.t === 'res') {
        connection.pending.get(message.id)?.finish(
          message.ok ? message.result : undefined,
          message.ok ? undefined : new ProtocolFailure(message.error),
        );
      }
    });
    return connection;
  }
}
