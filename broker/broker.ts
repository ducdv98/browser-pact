import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:net';
import type { Socket } from 'node:net';
import packageInfo from '../package.json' with { type: 'json' };
import { PROTOCOL_VERSION } from '../shared/protocol.ts';
import type {
  AgentEvent, BrokerToExtension, ExtensionToBroker, Operation, ProtocolError, Request,
} from '../shared/protocol.ts';
import { parentBrowser } from './browser.ts';
import { MAX_LINE_BYTES, readClientLines, sendClient } from './client-io.ts';
import { jsonObject, parseMessage, readNative, sendNative } from './native-io.ts';
import { brokerPaths, listenPrivately, loadToken } from './paths.ts';

const { version } = packageInfo;
const operations = {
  hello: true,
  capabilities: true,
  'spaces.list': true,
  'spaces.create': true,
  'spaces.close': true,
  'spaces.switch': true,
  'spaces.rename': true,
  'space.claim': true,
  'space.release': true,
  'space.resume': true,
  'space.handoff': true,
  'space.setStatus': true,
  'space.markError': true,
  'tabs.list': true,
  'tabs.create': true,
  'tabs.close': true,
  'tabs.activate': true,
  'tabs.adopt': true,
  'tabs.navigate': true,
  'downloads.list': true,
  cdp: true,
  'input.batch': true,
  screenshot: true,
  'record.state': true,
  'panel.report': true,
  'panel.report-copy': true,
  'run.cancel': true,
} satisfies Record<Operation, true>;

const requestTooLarge = { code: 'BAD_REQUEST', message: 'Request exceeds 1 MB.' } as const;
const invalidToken = { code: 'UNAUTHORIZED', message: 'Invalid or missing token.' } as const;
const extensionUnavailable = {
  code: 'EXTENSION_NOT_CONNECTED', message: 'The extension is not connected.',
} as const;

interface Agent {
  socket: Socket;
  agentKey: string;
  agentName: string;
  reconnectProof: string;
  pending: Set<number>;
}

const agents = new Map<string, Agent>();
const pending = new Map<number, { agent: Agent; clientId: number }>();
const sockets = new Set<Socket>();
const shutdown = new AbortController();
const browser = parentBrowser();
let token = '';
let tokenBytes: Buffer;
let extensionReady = false;
let nextRequestId = 0;

function log(message: string) {
  process.stderr.write((token ? message.replaceAll(token, '<token>') : message) + '\n');
}

function matchesToken(value: unknown) {
  if (typeof value !== 'string') return false;
  const candidate = Buffer.from(value);
  return candidate.length === tokenBytes.length && timingSafeEqual(tokenBytes, candidate);
}

function reconnectProof(value: unknown) {
  const secret = typeof value === 'string' && value.length === 43 &&
    Buffer.from(value, 'base64url').toString('base64url') === value
    ? value : randomBytes(32).toString('base64url');
  return createHash('sha256').update(secret).digest('hex');
}

function rejectHello(socket: Socket, error: ProtocolError) {
  sendClient(socket, { t: 'bye', error });
  socket.end();
}

function announceAgent(agent: Agent, connected: boolean) {
  const { agentKey, agentName, reconnectProof } = agent;
  const announcement: BrokerToExtension = { t: 'agent', agentKey, agentName, connected };
  if (connected) announcement.reconnectProof = reconnectProof;
  sendNative(announcement);
}

function authenticate(socket: Socket, message: Record<string, unknown> | undefined): Agent | undefined {
  if (message?.t !== 'hello' || !matchesToken(message.token)) {
    rejectHello(socket, invalidToken);
    return;
  }
  if (message.protocol !== PROTOCOL_VERSION && message.protocol !== PROTOCOL_VERSION - 1) {
    const requested = typeof message.protocol === 'number' ? message.protocol : 'unknown';
    rejectHello(socket, {
      code: 'BAD_REQUEST',
      message: `Protocol ${requested} unsupported; broker ${version} speaks ${PROTOCOL_VERSION}. Restart the agent session.`,
    });
    return;
  }

  const { agentKey } = message;
  if (typeof agentKey !== 'string' || agentKey.length < 8 || agentKey.length > 64 || /[^\w-]/.test(agentKey)) {
    rejectHello(socket, { code: 'BAD_REQUEST', message: 'Invalid agentKey.' });
    return;
  }
  if (agents.has(agentKey)) {
    rejectHello(socket, { code: 'UNAUTHORIZED', message: 'This agentKey is already connected.' });
    return;
  }
  const agentName = typeof message.agentName === 'string'
    ? message.agentName.replace(/[^\w .:@#()-]/g, '').slice(0, 64)
    : '';
  const agent: Agent = {
    socket, agentKey, agentName: agentName || 'agent',
    reconnectProof: reconnectProof(message.reconnectSecret), pending: new Set(),
  };
  agents.set(agentKey, agent);
  sendClient(socket, { t: 'welcome', agentKey, extensionReady, browser, version });
  if (extensionReady) announceAgent(agent, true);
  return agent;
}

function handleRequest(agent: Agent, message: Record<string, unknown> | undefined, oversized: boolean) {
  const clientId = typeof message?.id === 'number' && Number.isSafeInteger(message.id)
    ? message.id : undefined;
  const fail = (error: ProtocolError) =>
    sendClient(agent.socket, { t: 'res', id: clientId ?? 0, ok: false, error });

  if (oversized) return fail(requestTooLarge);
  if (message?.t !== 'req' || clientId === undefined || !jsonObject(message.args)) {
    return fail({ code: 'BAD_REQUEST', message: 'Invalid request.' });
  }
  if (typeof message.op !== 'string' || !Object.hasOwn(operations, message.op)) {
    return fail({ code: 'BAD_REQUEST', message: 'Unknown operation.' });
  }
  if (!extensionReady) return fail(extensionUnavailable);

  // The extension validates operation arguments and decides whether the request may run.
  const request = { t: 'req', id: ++nextRequestId, op: message.op, args: message.args } as Request;
  if (!sendNative({ ...request, agentKey: agent.agentKey })) return fail(requestTooLarge);
  pending.set(request.id, { agent, clientId });
  agent.pending.add(request.id);
}

function broadcast(event: AgentEvent) {
  for (const { socket } of agents.values()) sendClient(socket, { t: 'evt', event });
}

function receiveNative(message: Record<string, unknown>) {
  if (message.t === 'ready' && typeof message.extensionVersion === 'string' &&
      Number.isSafeInteger(message.protocol) && (message.layout === 'dev' || message.layout === 'release')) {
    sendNative({ t: 'features', focusGuard: false });
    for (const agent of agents.values()) announceAgent(agent, true);
    if (!extensionReady) {
      extensionReady = true;
      broadcast({ type: 'extension', connected: true });
    }
    return;
  }
  if (!extensionReady) return;
  if (message.t === 'ping' && typeof message.n === 'number') {
    sendNative({ t: 'pong', n: message.n });
  } else if (message.t === 'res' && typeof message.id === 'number' &&
      (message.ok === true || (message.ok === false && jsonObject(message.error)))) {
    const reply = message as Extract<ExtensionToBroker, { t: 'res' }>;
    const request = pending.get(reply.id);
    if (!request) return;
    pending.delete(reply.id);
    request.agent.pending.delete(reply.id);
    sendClient(request.agent.socket, reply.ok
      ? { t: 'res', id: request.clientId, ok: true, result: reply.result }
      : { t: 'res', id: request.clientId, ok: false, error: reply.error });
  } else if (message.t === 'evt' && jsonObject(message.event)) {
    const event = message.event as AgentEvent;
    if (message.agentKey === null) broadcast(event);
    if (typeof message.agentKey === 'string') {
      const agent = agents.get(message.agentKey);
      if (agent) sendClient(agent.socket, { t: 'evt', event });
    }
  }
}

const server = createServer((socket) => {
  if (shutdown.signal.aborted) {
    socket.destroy();
    return;
  }
  sockets.add(socket);
  let agent: Agent | undefined;
  const deadline = setTimeout(() => socket.destroy(), 5_000);
  socket.on('error', () => socket.destroy());
  socket.once('close', () => {
    clearTimeout(deadline);
    sockets.delete(socket);
    if (!agent) return;
    agents.delete(agent.agentKey);
    for (const id of agent.pending) pending.delete(id);
    if (extensionReady) announceAgent(agent, false);
  });
  readClientLines(socket, (line) => {
    const oversized = line.length > MAX_LINE_BYTES;
    if (agent) handleRequest(agent, parseMessage(line), oversized);
    else if (oversized) rejectHello(socket, requestTooLarge);
    else {
      agent = authenticate(socket, parseMessage(line));
      if (agent) clearTimeout(deadline);
    }
  });
});

function stop() {
  if (shutdown.signal.aborted) return;
  shutdown.abort();
  extensionReady = false;
  broadcast({ type: 'extension', connected: false });
  process.stdin.destroy();
  process.stdout.destroy();
  if (server.listening) server.close();
  for (const socket of sockets) socket.destroySoon();
  setTimeout(() => {
    for (const socket of sockets) socket.destroy();
  }, 500).unref();
}

function fail(error: unknown) {
  if (shutdown.signal.aborted) return;
  process.exitCode = 1;
  log(error instanceof Error ? error.message : 'The Broker failed.');
  stop();
}

async function start() {
  process.umask(0o077);
  const paths = brokerPaths();
  token = loadToken(paths.home);
  tokenBytes = Buffer.from(token);
  const serving = await listenPrivately(server, paths, shutdown.signal);
  if (shutdown.signal.aborted) {
    if (server.listening) server.close();
    return;
  }
  if (!serving) {
    log('Another browser owns the Broker socket.');
    process.stdin.resume();
    return;
  }
  server.on('error', fail);
  readNative(receiveNative, () => fail(new Error('Invalid native message frame.')));
  log('Broker ready');
}

process.stdin.once('end', stop);
process.stdin.on('error', stop);
process.stdout.on('error', stop);
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
await start().catch(fail);
