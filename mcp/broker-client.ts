import { randomBytes } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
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
import { isControlError } from './tool-call-context.ts';
import type { ToolCallContext } from './tool-call-context.ts';
import type {
  AgentEvent, BrokerToClient, Hello, Operation, OperationArgs, SpaceSummary, Welcome,
} from '../shared/protocol.ts';

const agentKey = randomBytes(12).toString('base64url');
const reconnectSecret = randomBytes(32).toString('base64url');
const unavailable = {
  code: 'EXTENSION_NOT_CONNECTED',
  message: 'The extension is not connected.',
} as const;
const pausable = new Set<Operation>([
  'spaces.close', 'spaces.rename', 'spaces.switch', 'tabs.list', 'tabs.create',
  'tabs.close', 'tabs.adopt', 'tabs.activate', 'tabs.navigate', 'tabs.snapshot', 'tabs.frames', 'page.script', 'page.watch', 'cdp', 'input.batch', 'capabilities', 'screenshot',
]);

interface Pending {
  parts?: string[];
  /** Gives a request that a pause can hold back its whole time again. */
  restart?: () => void;
  finish: (result: unknown, error?: Error) => void;
}

interface Connection {
  socket: Socket;
  ready: Promise<Welcome>;
  pending: Map<number, Pending>;
  welcome?: Welcome;
}

interface RunContext {
  id: string;
  signal: AbortSignal;
  spaceId: number;
}

export class BrokerClient extends EventEmitter<{ event: [AgentEvent] }> {
  private readonly run = new AsyncLocalStorage<RunContext>();
  private readonly call = new AsyncLocalStorage<ToolCallContext>();
  private readonly pausedSpaces = new Set<number>();
  readonly home: string;
  readonly agentName = process.env.BROWSER_PACT_AGENT_NAME ?? `claude-code-${process.pid}`;
  private readonly requiredBrowser?: 'firefox';
  private connection?: Connection;
  private nextId = 0;

  constructor(options: { home?: string; browser?: 'firefox' } = {}) {
    super();
    this.home = options.home ?? resolveStateFolder(homedir(), process.env);
    this.requiredBrowser = options.browser;
  }

  get browser() {
    return this.connection?.welcome?.browser ?? { key: 'unknown' as const };
  }

  private noticeShown = false;

  /** Said once when the Broker was updated past this server's protocol; the server keeps working. */
  updateNotice(): string | undefined {
    const newest = this.connection?.welcome?.brokerProtocol;
    if (this.noticeShown || newest === undefined || newest <= PROTOCOL_VERSION) return undefined;
    this.noticeShown = true;
    return 'browser-pact was updated. This session still works; restart your agent client to use the new version.';
  }

  inRun<T>(context: RunContext, call: () => T): T {
    return this.run.run(context, call);
  }

  get runContext() {
    return this.run.getStore();
  }

  /** Runs what must go on although the run or the tool call around it has ended. */
  outsideRun<T>(call: () => T): T {
    return this.run.exit(() => this.call.exit(call));
  }

  /** Ties all requests of a tool call to it: one that is refused ends the call, and an ended call sends nothing more. */
  inCall<T>(call: ToolCallContext, run: () => T): T {
    return this.call.run(call, run);
  }

  get toolCall() {
    return this.call.getStore();
  }

  /** Ends what waits of a run, or a request by its `cancelId`. */
  async cancelRun(runId: string) {
    if (!this.connection || this.connection.socket.destroyed) return;
    await this.outsideRun(() => this.request('run.cancel', { runId }, 1_000)).catch(() => undefined);
  }

  request<Result = unknown, Op extends Operation = Operation>(
    op: Op, args: OperationArgs[Op] & { runId?: string }, timeoutMs = 60_000, signal?: AbortSignal,
  ): Promise<Result> {
    const run = this.run.getStore();
    const call = this.call.getStore();
    if (call?.error) return Promise.reject(call.error);
    const cancellation = run && signal ? AbortSignal.any([run.signal, signal]) : signal ?? run?.signal;
    if (this.connection?.socket.destroyed) this.connectionLost(this.connection);
    if (cancellation?.aborted) return Promise.reject(cancellation.reason);
    const connection = this.connection ?? this.outsideRun(() => this.connect());
    const id = ++this.nextId;
    const cancelId = `request-${id}`;
    const giveUp = () => { if (op !== 'run.cancel') void this.cancelRun(cancelId); };
    const replyBudget = timeoutMs + (pausable.has(op) ? PAUSE_TIMEOUT_MS : 0);
    return new Promise((resolve, reject) => {
      const finish = (result: unknown, error?: Error) => {
        clearTimeout(timer);
        cancellation?.removeEventListener('abort', abort);
        connection.pending.delete(id);
        if (isControlError(error)) call?.end(error);
        if (error) reject(error);
        else resolve(result as Result);
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      const expire = () => {
        finish(undefined, new ProtocolFailure({
          code: 'TIMEOUT',
          message: 'The Broker did not reply before the deadline.',
          data: { noReply: true },
        }));
        giveUp();
      };
      const restart = () => {
        clearTimeout(timer);
        timer = setTimeout(expire, replyBudget);
      };
      restart();
      // What an ended call still waits for must not go out. Its reply tells how much of it did.
      call?.ended.catch(() => { if (connection.pending.has(id)) giveUp(); });
      const abort = () => finish(undefined, cancellation?.reason);
      connection.pending.set(id, { finish, ...(pausable.has(op) ? { restart } : {}) });
      cancellation?.addEventListener('abort', abort, { once: true });
      void connection.ready.then((welcome) => {
        if (!connection.pending.has(id)) return;
        if (this.requiredBrowser === 'firefox' && welcome.firefoxAgent !== true) {
          finish(undefined, new ProtocolFailure({
            code: 'EXTENSION_NOT_CONNECTED', message: 'The Broker does not support Firefox Agent commands. Restart the browser-pact profile.',
          }));
          return;
        }
        try {
          connection.socket.write(JSON.stringify({ t: 'req', id, op, args: { ...args, ...(run ? { runId: run.id } : {}), cancelId } }) + '\n');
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

  /** The time for a reply allows for one long pause. After each pause it begins again. */
  private followPause({ pending }: Connection, { spaceId, control }: SpaceSummary) {
    if (control === 'AGENT_PAUSED') this.pausedSpaces.add(spaceId);
    else if (this.pausedSpaces.delete(spaceId)) for (const { restart } of pending.values()) restart?.();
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
        ...(this.requiredBrowser ? { browser: this.requiredBrowser } : {}),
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
        if (message.event.type === 'control') this.followPause(connection, message.event.space);
        this.emit('event', message.event);
      } else if (message.t === 'part') {
        const request = connection.pending.get(message.id);
        if (request) (request.parts ??= []).push(message.data);
      } else if (message.t === 'res') {
        const request = connection.pending.get(message.id);
        request?.finish(
          message.ok ? request.parts ? JSON.parse(request.parts.join('')) : message.result : undefined,
          message.ok ? undefined : new ProtocolFailure(message.error),
        );
      }
    });
    return connection;
  }
}
