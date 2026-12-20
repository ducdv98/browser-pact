import { NATIVE_HOST_NAME } from '../../../shared/identity.ts';
import { ProtocolFailure, protocolError } from '../../../shared/protocol-error.ts';
import { PROTOCOL_VERSION } from '../../../shared/protocol.ts';
import type { BrokerToExtension, ExtensionToBroker } from '../../../shared/protocol.ts';
import { SpaceRegistry } from './spaces.ts';

const registry = new SpaceRegistry();
let port: chrome.runtime.Port | undefined;
let retry: ReturnType<typeof setTimeout> | undefined;
let retryDelay = 1_000;

function scheduleReconnect() {
  retry = setTimeout(() => {
    retry = undefined;
    connect();
  }, retryDelay);
  retryDelay = Math.min(30_000, retryDelay * 2);
}

async function sendReady(connection: chrome.runtime.Port) {
  const release = await fetch(chrome.runtime.getURL('release.json')).then((response) => response.ok, () => false);
  if (connection !== port) return;
  send(connection, {
    t: 'ready', protocol: PROTOCOL_VERSION,
    extensionVersion: chrome.runtime.getManifest().version, layout: release ? 'release' : 'dev',
  });
}

function send(connection: chrome.runtime.Port, message: ExtensionToBroker) {
  if (connection !== port) return;
  try {
    connection.postMessage(message);
  } catch {
    disconnected(connection);
  }
}

function disconnected(connection: chrome.runtime.Port) {
  if (connection !== port) return;
  port = undefined;
  connection.disconnect();
  registry.disconnectAgents();
  scheduleReconnect();
}

async function handleRequest(
  connection: chrome.runtime.Port, request: Extract<BrokerToExtension, { t: 'req' }>,
) {
  try {
    const agent = registry.requireAgent(request.agentKey);
    switch (request.op) {
      case 'hello':
        return send(connection, { t: 'res', id: request.id, ok: true, result: { ok: true } });
      case 'spaces.list':
        return send(connection, { t: 'res', id: request.id, ok: true, result: registry.list(agent) });
      case 'spaces.create': {
        const space = await registry.create(agent, request.args);
        if (space.ownerConnected && registry.requireAgent(request.agentKey) === agent) {
          send(connection, { t: 'evt', agentKey: agent.agentKey, event: { type: 'control', space } });
        }
        return send(connection, { t: 'res', id: request.id, ok: true, result: space });
      }
      default:
        throw new ProtocolFailure({ code: 'INTERNAL', message: 'Not implemented in this build.' });
    }
  } catch (error) {
    send(connection, { t: 'res', id: request.id, ok: false, error: protocolError(error) });
  }
}

function connect() {
  if (port || retry !== undefined) return;
  let connection: chrome.runtime.Port;
  try {
    connection = chrome.runtime.connectNative(NATIVE_HOST_NAME);
  } catch {
    scheduleReconnect();
    return;
  }
  port = connection;
  connection.onDisconnect.addListener(() => {
    // Read lastError while Chrome makes it available for this event.
    void chrome.runtime.lastError;
    disconnected(connection);
  });
  connection.onMessage.addListener((message: BrokerToExtension) => {
    if (connection !== port) return;
    switch (message.t) {
      case 'features':
        retryDelay = 1_000;
        break;
      case 'agent':
        registry.updateAgent(message);
        break;
      case 'req':
        void handleRequest(connection, message);
        break;
      case 'ping':
        send(connection, { t: 'pong', n: message.n });
        break;
    }
  });
  void sendReady(connection);
}

chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(connect);
connect();
