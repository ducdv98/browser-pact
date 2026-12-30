import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:net';
import type { Socket } from 'node:net';
import { homedir } from 'node:os';
import packageInfo from '../package.json' with { type: 'json' };
import { firefoxUnavailable, HOLDER_SECRET } from '../firefox/holder-wire.ts';
import { cleanAgentName, resolveStateFolder } from '../shared/identity.ts';
import { FIREFOX_PERSON_STEPS, FIREFOX_STEPS } from '../shared/firefox-commands.ts';
import type { FirefoxApproval } from '../shared/firefox-commands.ts';
import { ProtocolFailure, protocolError } from '../shared/protocol-error.ts';
import { PROTOCOL_VERSION } from '../shared/protocol.ts';
import type {
  AgentEvent, BrokerToExtension, ExtensionToBroker, Operation, ProtocolError, Request,
} from '../shared/protocol.ts';
import { parentBrowser } from './browser.ts';
import { MAX_LINE_BYTES, readClientLines, sendClient, sendClientInParts } from './client-io.ts';
import { connectFirefoxHolder } from './firefox-holder.ts';
import { executeFirefoxStep } from './firefox-commands.ts';
import { createFirefoxObserver } from './firefox-observe.ts';
import { createFocusGuard, runCommand } from './focus-guard.ts';
import type { FocusGuard } from './focus-guard.ts';
import { jsonObject, parseMessage, readNative, sendNative } from './native-io.ts';
import { brokerPaths, listenPrivately, loadToken } from './paths.ts';
import { startWatchdogProcess, runUpdateWatchdog, realSleep } from './update-switch.ts';
import { createUpdater } from './updater.ts';
import { releasePolicy, verifyBundleWithTrustRoot } from './update-verify.ts';
import { VERSION } from '../shared/version.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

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
  'space.giveBackNote': true,
  'space.authorizeGiveBackNotes': true,
  'space.readGiveBackNote': true,
  'tabs.list': true,
  'tabs.create': true,
  'tabs.close': true,
  'tabs.activate': true,
  'tabs.adopt': true,
  'tabs.navigate': true,
  'tabs.snapshot': true,
  'tabs.frames': true,
  'page.script': true,
  'page.watch': true,
  'page.settings': true,
  'page.body': true,
  'page.upload': true,
  'page.dialog': true,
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
  requiresFirefox: boolean;
  pending: Set<number>;
}

interface PendingRequest {
  agent: Agent;
  clientId: number;
  operation: Operation;
  firefoxStep: number;
  /** What Firefox read for this request, held back until the extension answers it. */
  firefoxRead?: unknown;
  forwarding: boolean;
  underWay?: Promise<void>;
}

const switchingMessage = {
  code: 'EXTENSION_NOT_CONNECTED',
  message: 'browser-pact is installing an update and restarts in a few seconds. Retry then.',
} as const;

type NativeHandler = (message: Record<string, unknown>) => void;

/** The link to the extension: the native messaging pipe, or a stand-in in tests. */
export interface NativeLink {
  subscribe(handler: NativeHandler, invalidFrame?: () => void): () => void;
  send(message: BrokerToExtension): boolean;
}

export type BrokerUpdater = ReturnType<typeof createUpdater>;

export interface BrokerOptions {
  home?: string;
  native?: NativeLink;
  updater?: BrokerUpdater;
  focusGuard?: FocusGuard;
  /** Drive the updater from a timer. Tests call tick themselves. */
  tickMs?: number;
  /** Fail the process on a fatal error instead of only stopping. */
  standalone?: boolean;
}

const stdioLink: NativeLink = {
  subscribe(handler, invalidFrame = () => {}) {
    readNative(handler, invalidFrame);
    return () => {};
  },
  send: sendNative,
};

function minimumProtocol(home: string) {
  try {
    const manifest = JSON.parse(readFileSync(join(home, 'current/manifest.json'), 'utf8'));
    const minimum = manifest?.protocol?.min;
    if (Number.isInteger(minimum)) return Math.min(PROTOCOL_VERSION, Math.max(PROTOCOL_VERSION - 1, minimum));
  } catch {
    // A development layout has no manifest.
  }
  return PROTOCOL_VERSION - 1;
}

export async function startBroker(options: BrokerOptions = {}) {
  const native = options.native ?? stdioLink;
  const { updater, focusGuard } = options;
  const agents = new Map<string, Agent>();
  const pending = new Map<number, PendingRequest>();
  const sockets = new Set<Socket>();
  const shutdown = new AbortController();
  const browser = parentBrowser();
  const nativeHandlers = new Set<NativeHandler>();
  let token = '';
  let tokenBytes: Buffer;
  let extensionReady = false;
  let extensionInfo: { version: string; layout: 'dev' | 'release' } | undefined;
  let switching = false;
  let nextRequestId = 0;
  let minimum = PROTOCOL_VERSION - 1;
  let unsubscribe = () => {};
  let ticker: ReturnType<typeof setInterval> | undefined;
  let closed: Promise<void> | undefined;
  let firefoxHolder: ReturnType<typeof connectFirefoxHolder> | undefined;
  /** The Session holder went away while this Broker ran. Only a Firefox restart brings it back. */
  let firefoxLost = false;
  /** What an Agent sees and changes of its tabs beside the steps that the extension approves one by one. */
  const observer = createFirefoxObserver({
    notify: (message) => { sendNativeMessage(message); },
    command: async <Result>(method: string, params: object) => {
      if (!firefoxHolder) throw firefoxUnavailable('This Broker has no Firefox session.');
      return firefoxHolder.command<Result>(method, params);
    },
    deliver(agentKey, event) {
      const agent = agents.get(agentKey);
      if (agent) sendClient(agent.socket, { t: 'evt', event });
    },
  });
  const broker = {
    close: stop,
    // Only broker code can issue a command. Agent approvals use the scoped step handler below.
    async firefoxCommand<Result = unknown>(method: string, params: object): Promise<Result> {
      if (!firefoxHolder) throw firefoxUnavailable('This Broker has no Firefox session.');
      return firefoxHolder.command<Result>(method, params);
    },
  };

  const sendNativeMessage = (message: BrokerToExtension) => native.send(message);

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
    sendNativeMessage(announcement);
  }

  function authenticate(socket: Socket, message: Record<string, unknown> | undefined): Agent | undefined {
    if (message?.t !== 'hello' || !matchesToken(message.token)) {
      rejectHello(socket, invalidToken);
      return;
    }
    if (typeof message.protocol !== 'number' || message.protocol > PROTOCOL_VERSION || message.protocol < minimum) {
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
    const agentName = cleanAgentName(typeof message.agentName === 'string' ? message.agentName : '');
    const agent: Agent = {
      socket, agentKey, agentName,
      reconnectProof: reconnectProof(message.reconnectSecret), requiresFirefox: message.browser === 'firefox', pending: new Set(),
    };
    agents.set(agentKey, agent);
    sendClient(socket, {
      t: 'welcome', agentKey, extensionReady, extensionVersion: extensionInfo?.version ?? null, browser, version,
      ...(agent.requiresFirefox && browser.key === 'firefox' ? { firefoxAgent: true } : {}),
      protocol: message.protocol, brokerProtocol: PROTOCOL_VERSION, update: updater?.status(),
    });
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
    if (switching) return fail(switchingMessage);
    if ((agent.requiresFirefox || browser.key === 'firefox') && (browser.key !== 'firefox' || !firefoxHolder?.connected)) {
      return fail({
        code: 'EXTENSION_NOT_CONNECTED',
        message: firefoxLost ? 'browser-pact lost its connection to Firefox. Close and restart Firefox.'
          : 'The Broker is not connected to the browser-pact Firefox profile.',
      });
    }
    if (!extensionReady) return fail(extensionUnavailable);

    // The extension validates operation arguments and decides whether the request may run.
    const request = { t: 'req', id: ++nextRequestId, op: message.op, args: message.args } as Request;
    if (!sendNativeMessage({ ...request, agentKey: agent.agentKey })) return fail(requestTooLarge);
    pending.set(request.id, { agent, clientId, operation: request.op, firefoxStep: 0, forwarding: false });
    agent.pending.add(request.id);
  }

  function broadcast(event: AgentEvent) {
    for (const { socket } of agents.values()) sendClient(socket, { t: 'evt', event });
  }

  /** A step that the extension asks for on the Person's behalf. No Agent gets what it returns. */
  async function forwardPerson({ requestId, id, step }: FirefoxApproval) {
    const holder = firefoxHolder;
    try {
      if (!jsonObject(step) || !FIREFOX_PERSON_STEPS.includes(step.kind)) {
        throw new ProtocolFailure({ code: 'BAD_REQUEST', message: 'Firefox takes no such step for the Person.' });
      }
      if (!holder) throw new ProtocolFailure({ code: 'EXTENSION_NOT_CONNECTED', message: 'Firefox is not connected.' });
      const result = await executeFirefoxStep((method, params) => holder.command(method, params), step);
      sendNativeMessage({ t: 'firefox.done', requestId, id, ok: true, result });
    } catch (error) {
      sendNativeMessage({ t: 'firefox.done', requestId, id, ok: false, error: protocolError(error) });
    }
  }

  async function forwardFirefox(message: FirefoxApproval) {
    const { requestId, id, step } = message;
    const request = pending.get(requestId);
    // Letting go does not wait its turn: it comes while the step that it lets go of can still be under way.
    const letsGo = jsonObject(step) && step.kind === 'input' && step.input?.type === 'release-all';
    if (!firefoxHolder || !request || request.forwarding && !letsGo ||
      id !== request.firefoxStep + 1 || !jsonObject(step) ||
      !FIREFOX_STEPS[request.operation]?.some((kind) => kind === step.kind)) return;
    request.firefoxStep = id;
    if (step.kind === 'input' && step.input?.type === 'release-all') {
      const context = step.frame ?? step.context;
      // Also when the request is gone by then. A dialog holds up the step under way, and the release with it.
      if (!observer.prompted(context)) await request.underWay;
      await observer.release(context);
      if (pending.get(requestId) === request) sendNativeMessage({ t: 'firefox.done', requestId, id, ok: true, result: null });
      return;
    }
    request.forwarding = true;
    const underWay = Promise.withResolvers<void>();
    request.underWay = underWay.promise;
    try {
      const holder = firefoxHolder;
      const live = () => !shutdown.signal.aborted && !request.agent.socket.destroyed && pending.get(requestId) === request;
      if ('context' in step) await observer.ready(step.context);
      // Nothing may be started once what the Agent's scripts left running has been stopped.
      const agentScript = step.kind === 'script' && step.script?.realm === 'agent' ? step : undefined;
      const requireDriving = () => {
        if (agentScript && !observer.scripted(agentScript.context, agentScript.frame)) {
          throw new ProtocolFailure({ code: 'USER_IN_CONTROL', message: 'The Agent does not control this tab any more.' });
        }
      };
      requireDriving();
      const prompt = step.kind === 'dialog' ? observer.prompted(step.context) : undefined;
      let result = step.kind === 'settings' ? await observer.settings(step.context, step)
        : step.kind === 'body' ? await observer.body(step.context, step.request, step.data)
          : await executeFirefoxStep(
            // Looked at again as the script goes out: finding its frame takes a round trip.
            (method, params) => holder.command(method, params,
              method === 'script.callFunction' ? () => { requireDriving(); return live(); } : live),
            step,
            (method, params) => holder.command(method, params),
          );
      if (prompt) result = { type: prompt.type };
      const read = step.kind === 'snapshot' || step.kind === 'frames' || step.kind === 'script' || step.kind === 'body';
      // A page's content does not fit a native message to the extension, and the extension does not need it.
      if (read) request.firefoxRead = result;
      if (pending.get(requestId) === request &&
        !sendNativeMessage({ t: 'firefox.done', requestId, id, ok: true, result: read ? null : result })) {
        sendNativeMessage({
          t: 'firefox.done', requestId, id, ok: false,
          error: { code: 'INTERNAL', message: 'The Firefox reply exceeds the native messaging limit (1 MiB).' },
        });
      }
    } catch (error) {
      if (pending.get(requestId) === request) sendNativeMessage({
        t: 'firefox.done', requestId, id, ok: false, error: protocolError(error),
      });
    } finally {
      request.forwarding = false;
      underWay.resolve();
    }
  }

  function receiveNative(message: Record<string, unknown>) {
    for (const handler of nativeHandlers) handler(message);
    if (message.t === 'ready' && typeof message.extensionVersion === 'string' &&
        Number.isSafeInteger(message.protocol) && (message.layout === 'dev' || message.layout === 'release')) {
      extensionInfo = { version: message.extensionVersion, layout: message.layout };
      log(`Extension ready ${JSON.stringify({
        t: 'ready', extensionVersion: message.extensionVersion, protocol: message.protocol, layout: message.layout,
      })}`);
      sendNativeMessage({
        t: 'features', focusGuard: focusGuard?.available ?? false,
        display: process.platform !== 'linux' ? 'other'
          : process.env.XDG_SESSION_TYPE === 'x11' ? 'x11' : process.env.XDG_SESSION_TYPE === 'wayland' ? 'wayland' : 'other',
      });
      // An extension that starts anew knows of no tab that it had watched.
      observer.liftAll();
      for (const agent of agents.values()) announceAgent(agent, true);
      if (firefoxLost) sendNativeMessage({ t: 'firefox.lost' });
      if (!extensionReady) {
        extensionReady = true;
        broadcast({ type: 'extension', connected: true });
      }
      updater?.extensionReady();
      return;
    }
    if (!extensionReady) return;
    if (message.t === 'ping' && typeof message.n === 'number') {
      sendNativeMessage({ t: 'pong', n: message.n });
    } else if (message.t === 'quiet' && typeof message.id === 'number' && typeof message.ms === 'number') {
      // Only the extension link reaches here; Agents have no way to send `quiet`.
      const id = message.id;
      const expires = typeof message.expires === 'number' ? message.expires : undefined;
      void (focusGuard?.quiet({ id, ms: message.ms, expires }) ?? Promise.resolve(false))
        .then((ok) => sendNativeMessage({ t: 'quietDone', id, ok }), () => sendNativeMessage({ t: 'quietDone', id, ok: false }));
    } else if (message.t === 'quietRelease' && typeof message.id === 'number') {
      void focusGuard?.release(message.id);
    } else if (message.t === 'firefox.watch' && typeof message.context === 'string' && typeof message.tabId === 'number' &&
        typeof message.agentKey === 'string') {
      if (firefoxHolder && agents.has(message.agentKey)) {
        observer.watch({ context: message.context, tabId: message.tabId, agentKey: message.agentKey });
      }
    } else if (message.t === 'firefox.lift' && typeof message.context === 'string') {
      observer.lift(message.context);
    } else if (message.t === 'firefox.step' && typeof message.requestId === 'number' && typeof message.id === 'number') {
      // The extension numbers the Person's requests below zero, where no Agent request is.
      void (message.requestId < 0 ? forwardPerson : forwardFirefox)(message as FirefoxApproval);
    } else if (message.t === 'res' && typeof message.id === 'number' &&
        (message.ok === true || (message.ok === false && jsonObject(message.error)))) {
      const reply = message as Extract<ExtensionToBroker, { t: 'res' }>;
      const request = pending.get(reply.id);
      if (!request) return;
      pending.delete(reply.id);
      request.agent.pending.delete(reply.id);
      // A Firefox screenshot can be larger than one line to the Agent may be.
      if (reply.ok && request.operation === 'screenshot' && request.agent.requiresFirefox) {
        return sendClientInParts(request.agent.socket, request.clientId, reply.result);
      }
      sendClient(request.agent.socket, reply.ok
        ? {
          t: 'res', id: request.clientId, ok: true,
          result: request.firefoxRead === undefined ? reply.result : request.firefoxRead,
        }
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
      observer.liftAgent(agent.agentKey);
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

  function stop(): Promise<void> {
    if (closed) return closed;
    shutdown.abort();
    extensionReady = false;
    clearInterval(ticker);
    unsubscribe();
    firefoxHolder?.close();
    broadcast({ type: 'extension', connected: false });
    if (options.native === undefined) {
      process.stdin.destroy();
      process.stdout.destroy();
    }
    const finished = new Promise<void>((resolve) => {
      if (server.listening) server.close(() => resolve());
      else resolve();
    });
    for (const socket of sockets) socket.destroySoon();
    setTimeout(() => {
      for (const socket of sockets) socket.destroy();
    }, 500).unref();
    closed = Promise.all([finished, focusGuard?.close()]).then(() => {});
    return closed;
  }

  function fail(error: unknown) {
    if (shutdown.signal.aborted) return;
    if (options.standalone) process.exitCode = 1;
    log(error instanceof Error ? error.message : 'The Broker failed.');
    void stop();
  }

  process.umask(0o077);
  const paths = brokerPaths(options.home);
  token = loadToken(paths.home);
  tokenBytes = Buffer.from(token);
  minimum = minimumProtocol(paths.home);
  const serving = await listenPrivately(server, paths, shutdown.signal);
  // Another Broker that serves may have changed the setting just now.
  if (serving) await focusGuard?.repair();
  if (shutdown.signal.aborted) {
    if (server.listening) server.close();
    return broker;
  }
  if (!serving) {
    log('Another browser owns the Broker socket.');
    if (options.native === undefined) process.stdin.resume();
    return broker;
  }
  server.on('error', fail);
  const holderSecret = process.env[HOLDER_SECRET];
  if (holderSecret) firefoxHolder = connectFirefoxHolder(paths.home, holderSecret, () => {
    if (shutdown.signal.aborted) return;
    firefoxLost = true;
    if (extensionReady) sendNativeMessage({ t: 'firefox.lost' });
  }, (method, params) => observer.event(method, params));
  unsubscribe = native.subscribe(receiveNative, () => fail(new Error('Invalid native message frame.')));
  if (updater) {
    const detach = updater.attach({
      send: (message) => sendNativeMessage(message as BrokerToExtension),
      extension: () => extensionReady ? extensionInfo : undefined,
      busy: () => pending.size > 0,
      setSwitching(on) { switching = on; },
      onNative(handler) {
        nativeHandlers.add(handler);
        return () => nativeHandlers.delete(handler);
      },
    });
    const release = unsubscribe;
    unsubscribe = () => { detach(); release(); };
    if (options.tickMs) {
      ticker = setInterval(() => void updater.tick(), options.tickMs);
      ticker.unref();
    }
  }
  log('Broker ready');
  return broker;
}

function productionUpdater(home: string) {
  return createUpdater({
    home, version: VERSION, nodeVersion: process.versions.node, now: Date.now,
    policy: releasePolicy, fetch, verifyBundle: verifyBundleWithTrustRoot, log: (message) => process.stderr.write(message + '\n'),
    startWatchdog: () => startWatchdogProcess({ home, brokerPath: join(home, 'versions', VERSION, 'broker.mjs') }),
  });
}

async function main() {
  const home = resolveStateFolder(homedir(), process.env);
  if (process.argv.includes('--watchdog')) {
    await runUpdateWatchdog({
      home, now: Date.now, sleep: realSleep, ready: () => process.stdout.write('watchdog ready\n'),
    });
    return;
  }
  const broker = await startBroker({
    home,
    standalone: true,
    updater: productionUpdater(home),
    tickMs: 5_000,
    focusGuard: createFocusGuard({
      home, platform: process.platform, env: process.env, now: Date.now, run: runCommand,
      enabled: (() => {
        try {
          return JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8')).gnomeFocusGuard !== false;
        } catch {
          return true;
        }
      })(),
    }),
  });
  const stop = () => void broker.close();
  process.stdin.once('end', stop);
  process.stdin.on('error', stop);
  process.stdout.on('error', stop);
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

if (import.meta.main) {
  await main().catch((error: unknown) => {
    process.exitCode = 1;
    process.stderr.write((error instanceof Error ? error.message : 'The Broker failed.') + '\n');
  });
}
