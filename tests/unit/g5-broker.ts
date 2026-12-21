import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { rename } from 'node:fs/promises';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { PROTOCOL_VERSION } from '../../shared/protocol.ts';
import { connectPeer, temporaryHome } from './broker-wire.ts';
import type { Message } from './broker-wire.ts';
import { fakeGitHub, fakeVerifier, now, policy } from './g5-fixtures.ts';

export const token = 'a3'.repeat(32);
export const oldVersion = '0.0.1';
export const newVersion = '0.0.2';

export function fakeExtension() {
  const messages: Message[] = [];
  let receive: ((message: Message) => void) | undefined;
  const controls = { idle: true, prepared: true, declineReload: false };
  const send = (message: Message) => {
    assert.ok(receive, 'Broker is listening to the extension');
    receive(message);
  };
  const native = {
    subscribe(handler: (message: Message) => void) {
      receive = handler;
      return () => { receive = undefined; };
    },
    send(message: Message) {
      messages.push(message);
      const { t, id } = message;
      queueMicrotask(() => {
        if (t === 'idle?') send({ t: 'idle', id, idle: controls.idle });
        if (t === 'prepare') send({ t: 'prepared', id, ok: controls.prepared });
        if (t === 'reload' && controls.declineReload) send({ t: 'reloadDeclined', id });
      });
      return true;
    },
  };
  return { native, send, messages, controls };
}

type UpdaterOptions = {
  home: string; version: string; nodeVersion: string; now: () => number; policy: typeof policy;
  fetch: typeof fetch; verifyBundle: typeof fakeVerifier; log: (message: string) => void;
  startWatchdog: () => Promise<void>;
  rename?: typeof rename;
};
export type UpdaterFactory = (options: UpdaterOptions) => { tick(): Promise<void> };

export async function updateBroker(t: TestContext, createUpdater: UpdaterFactory, options: {
  layout?: 'dev' | 'release';
  nodeVersion?: string;
  settings?: { autoUpdate: boolean };
  github?: ReturnType<typeof fakeGitHub>;
  verification?: typeof fakeVerifier;
  state?: Record<string, unknown> | string;
  startWatchdog?: (home: string) => Promise<void>;
  idle?: boolean;
  rename?: typeof rename;
} = {}) {
  const state = temporaryHome(t);
  const { home } = state;
  const extension = fakeExtension();
  extension.controls.idle = options.idle ?? true;
  const gitHub = options.github ?? fakeGitHub();
  const logs: string[] = [];
  const socketPath = join(home, 'run/broker.sock');
  const updateFile = join(home, 'update.json');
  const readState = () => JSON.parse(readFileSync(updateFile, 'utf8'));
  mkdirSync(join(home, 'versions', oldVersion), { recursive: true, mode: 0o700 });
  mkdirSync(join(home, 'extension'), { mode: 0o700 });
  writeFileSync(join(home, 'token'), token, { mode: 0o600 });
  writeFileSync(join(home, 'versions/.browser-pact-managed'), '');
  writeFileSync(join(home, 'versions', oldVersion, '.browser-pact-managed'), '');
  writeFileSync(join(home, 'extension/release.json'), JSON.stringify({ version: oldVersion }));
  writeFileSync(join(home, 'versions', oldVersion, 'manifest.json'), JSON.stringify({
    name: 'browser-pact', version: oldVersion, protocol: { min: PROTOCOL_VERSION - 1, max: PROTOCOL_VERSION }, files: {},
  }));
  mkdirSync(join(home, 'versions', oldVersion, 'extension'));
  writeFileSync(join(home, 'versions', oldVersion, 'extension/release.json'), JSON.stringify({ version: oldVersion }));
  symlinkSync(`versions/${oldVersion}`, join(home, 'current'));
  if (options.settings) writeFileSync(join(home, 'settings.json'), JSON.stringify(options.settings));
  if (options.state !== undefined) {
    writeFileSync(updateFile, typeof options.state === 'string' ? options.state : JSON.stringify(options.state), { mode: 0o600 });
  }

  let clock = now;
  const makeUpdater = (version: string) => createUpdater({
    home, version, nodeVersion: options.nodeVersion ?? '24.15.0', now: () => clock, policy,
    fetch: gitHub.fetchAsset, verifyBundle: options.verification ?? fakeVerifier,
    log: (message) => logs.push(message),
    startWatchdog: async () => options.startWatchdog?.(home),
    rename: options.rename,
  });
  let updater = makeUpdater(oldVersion);
  // The fixture uses the real Agent socket and injects the native link and external update effects.
  const brokerModule = '../../broker/broker.ts';
  const { startBroker }: {
    startBroker(options: { home: string; native: typeof extension.native; updater: typeof updater }):
      Promise<{ close(): Promise<void> }>;
  } = await import(brokerModule);
  let broker = await startBroker({ home, native: extension.native, updater });
  state.defer(() => broker.close());
  extension.send({ t: 'ready', extensionVersion: oldVersion, protocol: PROTOCOL_VERSION, layout: options.layout ?? 'release' });

  async function connectAgent(protocol = PROTOCOL_VERSION) {
    const peer = await connectPeer(state, socketPath);
    peer.send({ t: 'hello', protocol, token, agentKey: 'fixture-agent', agentName: 'Fixture Agent' });
    const welcome = await peer.receive('welcome');
    return { peer, welcome };
  }

  return {
    home, socketPath, extension, gitHub, logs, readState, connectAgent,
    async restart(version: string) {
      await broker.close();
      updater = makeUpdater(version);
      broker = await startBroker({ home, native: extension.native, updater });
    },
    ready(version: string) {
      extension.send({ t: 'ready', extensionVersion: version, protocol: PROTOCOL_VERSION, layout: 'release' });
    },
    runDue: () => updater.tick(),
    advance(ms: number) { clock += ms; return updater.tick(); },
    get time() { return clock; },
  };
}
