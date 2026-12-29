import { debuggerAvailable, recoveryUnavailable, registerOverlay } from '#extension-platform';
import { NATIVE_HOST_NAME } from '../../../shared/identity.ts';
import { shieldActive } from '../../../shared/control.ts';
import { protocolError } from '../../../shared/protocol-error.ts';
import { PROTOCOL_VERSION } from '../../../shared/protocol.ts';
import type { BrokerToExtension, ExtensionToBroker } from '../../../shared/protocol.ts';
import { SpaceRegistry } from './spaces.ts';
import type { Agent, Space } from './spaces.ts';
import { Checkpoint } from './checkpoint.ts';
import { savedSpaceExpiryAlarm } from './dormant.ts';
import { registerOverviewApi } from './overview-api.ts';
import { DebuggerSessions } from './debugger-sessions.ts';
import { interruptible } from './space-queue.ts';
import { checkedFailure, failure, string } from './failure.ts';
import { TabOperations } from './tab-ops.ts';
import { registerPersonControls } from './person-controls.ts';
import { registerDockPrefs } from './dock-prefs.ts';
import { InputGate } from './input-gate.ts';
import { FirefoxInputGate } from './firefox-input.ts';
import { reportNavigations } from './firefox-events.ts';
import { FirefoxObservation } from './firefox-observation.ts';
import { Capture } from './capture.ts';
import { Downloads } from './downloads.ts';
import { OverlayChannel } from './overlay-channel.ts';
import { registerOverviewFeed } from './overview-feed.ts';
import { onceCovered } from './overlay-cover.ts';
import { registerOverviewOpen } from './overview-open.ts';
import { registerOverviewActions } from './overview-actions.ts';
import { registerHandoffNotice } from './handoff-notice.ts';
import { toolbarBadge } from './badge.ts';
import { RunRequests } from './run-requests.ts';
import { recordMode } from './record-mode.ts';
import { registerPanel } from './panel-api.ts';
import { PanelCapture } from './panel-capture.ts';
import { registerPanelShortcut } from './panel-open.ts';
import { createUpdatePreparation } from './update-prepare.ts';
import { focusClient } from './focus-client.ts';
import { GiveBackNotes } from './give-back-notes.ts';
import { ElementPicker } from './element-picker.ts';
import { FirefoxApprovals } from './firefox-navigation.ts';
import type { SendFirefoxStep } from './firefox-navigation.ts';

const giveBackNotes = new GiveBackNotes();
let observation: FirefoxObservation | undefined;
const registry: SpaceRegistry = new SpaceRegistry({
  send: (agentKey, event) => { if (port) send(port, { t: 'evt', agentKey, event }); },
  detach: (tabId, reason) => debuggerSessions.detach(tabId, reason),
  changed: () => {
    observation?.sync();
    checkpoint.changed();
    overviewFeed.changed();
    badge.changed();
    panel.changed();
  },
  activityChanged: () => overviewFeed.changed(),
  giveBackNotes,
  overlayChanged: (tabId) => updateOverlays(tabId),
});
const badge = toolbarBadge(function* () {
  for (const space of registry.liveSpaces()) yield space.summary;
});
if (!debuggerAvailable) observation = new FirefoxObservation(registry, (message) => { if (port) send(port, message); });
const debuggerSessions = new DebuggerSessions(registry);
const checkpoint = new Checkpoint(registry);
const recording = recordMode(registry, (tabId, mode) => channel.setRecordingMode(tabId, mode), badge.setRecording);
const channel = new OverlayChannel(recording.modeFor);
// In Firefox it is the Broker that looks at what is pointed at, in a step that no Agent asked for.
let personSteps = 0;
const picker = new ElementPicker(channel, debuggerAvailable ? debuggerSessions : {
  pickElement: (tab, point, signal) => tabs.pickElement(tab, point, signal, firefoxApprovals.forRequest(--personSteps, (message) => {
    if (!port) throw failure('EXTENSION_NOT_CONNECTED', 'The Broker disconnected.');
    send(port, message);
  })),
}, giveBackNotes, () => panel.changed());
const downloads = new Downloads(registry);
debuggerSessions.downloadListener = (tab, params) => downloads.begin(tab, params as { url?: string });
const capture = new Capture(debuggerSessions, channel);
const tabs = new TabOperations(registry, debuggerSessions, new InputGate(registry, debuggerSessions, channel), capture,
  debuggerAvailable ? undefined : new FirefoxInputGate(registry, channel), observation);
if (!debuggerAvailable) reportNavigations(registry);
let port: chrome.runtime.Port | undefined;
let inFlight = 0;
const updatePreparation = createUpdatePreparation({
  now: Date.now,
  isIdle: () => inFlight === 0 && ![...registry.liveSpaces()].some((space) => space.summary.owner !== null),
  saveCheckpoint: () => checkpoint.saveNow(),
});
const updateInstalling = () => failure('EXTENSION_NOT_CONNECTED', 'browser-pact is preparing an update. Retry in a few seconds.');
let retry: ReturnType<typeof setTimeout> | undefined;
let retryDelay = 1_000;
let cleaningUp = false;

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
  focusClient.reset();
  overviewFeed.setBrokerConnected(false);
  connection.disconnect();
  cleaningUp = true;
  panelCapture.clear();
  // Without the Broker nothing is lifted from here: the Session holder does that.
  observation?.reset();
  registry.disconnectAgents();
  void debuggerSessions.connectionLost().finally(() => {
    cleaningUp = false;
    scheduleReconnect();
  });
}

type BrokerRequest = Extract<BrokerToExtension, { t: 'req' }>;
const runRequests = new RunRequests();
const firefoxApprovals = new FirefoxApprovals();
const firefoxOperations = new Set([
  'hello', 'spaces.list', 'spaces.create', 'spaces.close', 'spaces.switch', 'spaces.rename',
  'tabs.list', 'tabs.create', 'tabs.close', 'tabs.activate', 'tabs.adopt', 'tabs.navigate',
  'tabs.snapshot', 'tabs.frames', 'page.script', 'page.watch', 'page.settings', 'page.body', 'page.upload', 'page.dialog', 'downloads.list', 'screenshot', 'input.batch', 'space.giveBackNote', 'space.authorizeGiveBackNotes', 'space.readGiveBackNote',
  'space.claim', 'space.release', 'space.resume', 'space.handoff', 'space.setStatus', 'space.markError',
]);

function canDeliverGiveBackNotes(space: Space, agent: Agent) {
  return !space.closed && registry.owner(space) === agent && shieldActive(space.summary);
}

async function operate(agent: Agent, request: BrokerRequest, queuedSignal?: AbortSignal, approve?: SendFirefoxStep) {
  const { op, args } = request;
  if (!debuggerAvailable && !firefoxOperations.has(op)) {
    throw failure('UNSUPPORTED', 'This operation is unavailable in Firefox.');
  }
  switch (op) {
    case 'hello': return { ok: true };
    case 'spaces.list': {
      if (args.spaceId === undefined) return registry.list(agent);
      const space = registry.getSpace(args.spaceId, agent);
      registry.requireOwner(space, agent);
      return registry.snapshot(space);
    }
    case 'spaces.create':
      if (!updatePreparation.canAssignSpace()) throw updateInstalling();
      return registry.create(agent, args);
    case 'tabs.close': return tabs.close(agent, args.tabId);
    case 'tabs.adopt': return tabs.adopt(agent, args.tabId);
    case 'tabs.activate': return tabs.activate(agent, args.tabId);
    case 'tabs.navigate': return tabs.navigate(agent, args, queuedSignal, approve);
    case 'tabs.snapshot':
    case 'tabs.frames': return tabs.read(agent, op, args, queuedSignal, approve);
    case 'cdp': return recording.screencastCommand(agent, args) ?? tabs.cdp(agent, args, queuedSignal);
    case 'input.batch': return tabs.inputBatch(agent, args, queuedSignal, approve);
    case 'page.script': return tabs.pageScript(agent, args, queuedSignal, approve);
    case 'page.watch': return tabs.watchPage(agent, args.tabId, queuedSignal, approve);
    case 'page.settings': return tabs.pageSettings(agent, args, queuedSignal, approve);
    case 'page.body': return tabs.pageBody(agent, args, queuedSignal, approve);
    case 'page.upload': return tabs.pageUpload(agent, args, queuedSignal, approve);
    case 'page.dialog': return tabs.pageDialog(agent, args, queuedSignal, approve);
    case 'screenshot': return tabs.screenshot(agent, args, queuedSignal);
    case 'record.state': return recording.set(agent, args, queuedSignal);
    case 'panel.report': return panel.publish(agent, args);
    case 'panel.report-copy': return panel.copyChunk(agent, args);
    case 'space.giveBackNote': {
      const space = 'tabId' in args ? registry.byTab(args.tabId)?.space : registry.liveSpace(args.spaceId);
      if (!space || !canDeliverGiveBackNotes(space, agent)) return null;
      const { spaceId } = space.summary;
      const notes = await giveBackNotes.peek(spaceId);
      if (!canDeliverGiveBackNotes(space, agent) || !notes.length) return null;
      return { spaceId, notes };
    }
    case 'space.authorizeGiveBackNotes': {
      const space = registry.liveSpace(args.spaceId);
      if (!space || !canDeliverGiveBackNotes(space, agent)) return null;
      string(args.throughNoteId, 'Give-back note ID', 36);
      return giveBackNotes.authorize(args.spaceId, args.throughNoteId, agent);
    }
    case 'space.readGiveBackNote': {
      string(args.deliveryId, 'Give-back delivery ID', 36);
      const finished = giveBackNotes.finish(args.spaceId, args.deliveryId, agent, args.delivered === true);
      if (!finished) throw failure('BAD_REQUEST', 'The Give-back note delivery expired.');
      if (args.delivered === true) panel.changed();
      await finished;
      return { ok: true };
    }
    case 'downloads.list': {
      const space = registry.getSpace(args.spaceId, agent);
      registry.requireOwner(space, agent);
      return downloads.list(space.summary.spaceId);
    }
    case 'capabilities': return tabs.capabilities(agent, args.tabId, queuedSignal);
    case 'tabs.list':
    case 'tabs.create':
    case 'spaces.switch':
    case 'spaces.close':
    case 'spaces.rename': {
      const space = registry.getSpace(args.spaceId, agent);
      return space.queue.run(() => registry.decision(space, agent), async (deadlineSignal) => {
        const signal = AbortSignal.any([deadlineSignal, space.commands.signal]);
        switch (op) {
          case 'tabs.list':
            await interruptible(registry.reconcile(space), signal);
            registry.requireOwner(space, agent);
            return tabs.list(space);
          case 'tabs.create': return interruptible(registry.mutate(space, agent, signal, () => tabs.create(space, args.url, args.active)), signal);
          case 'spaces.close': return registry.close(space, agent, signal);
          case 'spaces.rename': return registry.mutate(space, agent, signal, () => registry.rename(space, args.name));
          case 'spaces.switch': {
            return interruptible((async () => {
              focusClient.letFocusMove();
              await registry.mutate(space, agent, signal, () => chrome.windows.update(space.windowId, { focused: true }).catch(() => undefined));
              const deadline = performance.now() + 500;
              do {
                signal.throwIfAborted();
                if ((await chrome.windows.get(space.windowId).catch(() => undefined))?.focused) return { switched: true };
                await new Promise((resolve) => setTimeout(resolve, 25));
              } while (performance.now() < deadline);
              return { switched: false, note: debuggerAvailable ? 'Chrome did not focus the Space window.' : 'Firefox did not focus the Space window.' };
            })(), signal);
          }
        }
      });
    }
    case 'space.release':
    case 'space.handoff': {
      const space = registry.getSpace(args.spaceId, agent);
      if (op === 'space.release') return registry.apply(space, { type: 'AGENT_RELEASE', agent: agent.agentKey }, agent);
      string(args.reason, 'hand-off reason', 200);
      const summary = registry.apply(space, { type: 'AGENT_HANDOFF', agent: agent.agentKey, reason: args.reason }, agent);
      if (summary.actionRequired) void notifyHandoff(summary.spaceId, summary.actionRequired);
      return summary;
    }
    case 'space.claim':
      if (!updatePreparation.canAssignSpace()) throw updateInstalling();
      return registry.claim(args.spaceId, agent);
    case 'space.resume':
    case 'space.setStatus':
    case 'space.markError': {
      const space = registry.getSpace(args.spaceId, agent);
      return space.queue.executor.exclusive(() => {
        const agentKey = agent.agentKey;
        switch (op) {
          case 'space.resume': return registry.apply(space, { type: 'AGENT_RESUME', agent: agentKey }, agent);
          case 'space.setStatus': {
            const decision = registry.decision(space, agent);
            if (decision.kind === 'reject') throw failure(decision.code, decision.message);
            string(args.text, 'status text', 120);
            space.summary.statusText = args.text;
            registry.changed(space);
            return { ok: true };
          }
          case 'space.markError':
            registry.requireOwner(space, agent);
            string(args.message, 'error message', 300);
            space.summary.error = args.message;
            registry.changed(space);
            return registry.snapshot(space);
        }
      });
    }
    default: throw failure('INTERNAL', 'Not implemented in this build.');
  }
}

async function handleRequest(connection: chrome.runtime.Port, request: BrokerRequest) {
  inFlight += 1;
  try {
    const agent = registry.requireAgent(request.agentKey);
    const approve = debuggerAvailable ? undefined : firefoxApprovals.forRequest(request.id, (message) => {
      if (connection !== port) throw failure('EXTENSION_NOT_CONNECTED', 'The Broker disconnected.');
      send(connection, message);
    });
    const result = request.op === 'run.cancel'
      ? runRequests.cancel(agent, request.args.runId)
      : await runRequests.request(agent, request.args.runId, (run) =>
        // The MCP server can give up on one request, as well as end a whole run.
        runRequests.request(agent, request.args.cancelId, (own) =>
          operate(agent, request, run && own ? AbortSignal.any([run, own]) : run ?? own, approve)));
    send(connection, { t: 'res', id: request.id, ok: true, result });
  } catch (error) {
    send(connection, { t: 'res', id: request.id, ok: false, error: protocolError(checkedFailure(error)) });
  } finally {
    inFlight -= 1;
  }
}

function connect() {
  if (port || retry !== undefined || cleaningUp) return;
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
        focusClient.configure(message, (reply) => send(connection, reply));
        overviewFeed.setBrokerConnected(true);
        break;
      case 'update':
        overviewFeed.setUpdate({
          state: message.state,
          ...message.reason === undefined ? {} : { reason: message.reason },
          ...message.version === undefined ? {} : { version: message.version },
        });
        break;
      case 'agent':
        registry.updateAgent(message);
        break;
      case 'quietDone':
        focusClient.quietDone(message.id, message.ok);
        break;
      case 'idle?':
        send(connection, { t: 'idle', id: message.id, idle: updatePreparation.idle() });
        break;
      case 'prepare':
        void updatePreparation.prepare().then((ok) => send(connection, { t: 'prepared', id: message.id, ok }));
        break;
      case 'unreserve':
        updatePreparation.unreserve();
        break;
      case 'reload':
        if (updatePreparation.reload()) chrome.runtime.reload();
        else send(connection, { t: 'reloadDeclined', reason: 'The browser is busy.' });
        break;
      case 'req':
        void handleRequest(connection, message);
        break;
      case 'firefox.dialog':
        observation?.dialogs.set(message.tabId, message.open);
        break;
      case 'firefox.download':
        if (!debuggerAvailable) downloads.report(message);
        break;
      case 'firefox.done':
        if (!debuggerAvailable) firefoxApprovals.receive(message);
        break;
      case 'firefox.lost':
        if (!debuggerAvailable) registry.browserLost();
        break;
      case 'ping':
        send(connection, { t: 'pong', n: message.n });
        break;
    }
  });
  void sendReady(connection);
}

let browserStarting = false;
chrome.runtime.onStartup.addListener(() => { browserStarting = true; });
const recovered = checkpoint.recover(() => browserStarting)
  .catch((error) => console.warn('Space recovery failed', error))
  .then(() => giveBackNotes.restore(registry.liveSpaces()))
  .catch(() => console.warn('Could not restore Give-back notes for this browser run.'));
void recovered.then(badge.changed);
const overviewFeed = registerOverviewFeed(registry, recovered, capture);
const panelCapture = new PanelCapture(debuggerSessions);
const panel = registerPanel(registry, recovered, panelCapture, giveBackNotes, picker);
registerPanelShortcut(registry);
const openOverview = registerOverviewOpen(registry, recovered, () => registry.waitForRestoreWindowIds());
registerOverviewActions(registry, recovered);
registerOverviewApi(registry, checkpoint, recovered);
const notifyHandoff = registerHandoffNotice(registry, recovered);
if (!recoveryUnavailable) {
  chrome.alarms.onAlarm.addListener(({ name }) => {
    if (name === savedSpaceExpiryAlarm) void recovered.then(() => registry.expireSaved(Date.now()));
  });
  void chrome.alarms.get(savedSpaceExpiryAlarm).then((alarm) => {
    if (!alarm) return chrome.alarms.create(savedSpaceExpiryAlarm, { periodInMinutes: 60 });
  }).catch(() => undefined);
}
const updateOverlays = registerPersonControls(registry, recovered, channel, picker, openOverview);
registerDockPrefs(registry, recovered);
const overlayRegistered = onceCovered(registerOverlay);
const connectAfterRecovery = () => { void Promise.all([recovered, overlayRegistered]).then(connect); };
chrome.runtime.onStartup.addListener(connectAfterRecovery);
chrome.runtime.onInstalled.addListener(connectAfterRecovery);
connectAfterRecovery();
