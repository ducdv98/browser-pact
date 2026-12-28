import { randomUUID } from 'node:crypto';
import { PAUSE_TIMEOUT_MS } from '../../shared/executor.ts';
import { inputDeadlineMs, isInputPaused } from '../../shared/input-deadline.ts';
import { ProtocolFailure } from '../../shared/protocol-error.ts';
import type { AgentEvent, ElementPointerTarget, InputDocument, InputStep, JsonObject, SpaceSummary } from '../../shared/protocol.ts';
import { maskCredentials } from '../../shared/credential-mask.ts';
import type { BrokerClient } from '../broker-client.ts';
import { actionability, checkMatches, declaration, elementState, expression, fieldDeps, findElements } from '../page-scripts.ts';
import type { Actionable, MatchInfo, TargetSpec } from '../page-scripts.ts';
import { summarizeRequests } from '../receipt.ts';
import { buildDragPaths } from '../../shared/drag-paths.ts';
import type { Point } from '../../shared/drag-paths.ts';
import { ambiguousTarget, checkSelectorSyntax, coveredTarget, notFoundTarget, removedTarget, staleRef } from '../selector-errors.ts';
import type { TargetError } from '../selector-errors.ts';
import { buildSnapshot, createSnapshotRefs } from '../snapshot.ts';
import type { DomInfo, SnapshotDocument, SnapshotRefs } from '../snapshot.ts';
import { ToolCall } from './tool-call.ts';
import { isControlError } from '../tool-call-context.ts';
import { matchRule } from '../emulation-settings.ts';
import type { Emulation, InterceptRule } from '../emulation-settings.ts';
import { fail } from '../browser-driver.ts';
import type {
  BodyReadOptions, BrowserDriver, CallOptions, ClickOptions, ConsoleEntry, DocumentHandle, Download, EvaluateOptions,
  InputOptions, NavigateOptions, NavigationCount, NetRecord, RemoteHandle, RequestBody, Resolved, ResponseBody,
  Screenshot, ScreenshotOptions, TabState as BrowserTabState, TypeOptions,
} from '../browser-driver.ts';
import { emulationCommands } from './emulation.ts';
import { chordSteps, keyDescriptor } from './keys.ts';

export const NETWORK_LIMIT = 400;
export const CONSOLE_LIMIT = 400;
export const EVENT_LIMIT = 1500;
const IN_FLIGHT_GRACE_MS = 150;
const SEARCHED_FRAMES = 50;
/** How Chrome says that the document a command was meant for is not there any more. */
export const CONTEXT_GONE = /cannot find context|could not find object|no frame (?:for|with) given id|navigated or closed|context was destroyed|promise was collected|same javascript world/i;
/** How long a page that asked for another document may take to begin loading it. */
export const NAVIGATION_START_MS = 100;
/** Tools that wait for the page, which answers nothing while a JavaScript dialog is open. */
const PAGE_TOOLS = new Set(['click', 'type', 'press', 'select', 'drag', 'hover', 'scroll', 'upload', 'snapshot', 'screenshot',
  'wait', 'evaluate', 'emulate', 'run'].map((name) => `browser_${name}`));
/** Tools that also end at once when their tab or Space goes away. The others learn that from their next request. */
const WATCHING_TOOLS = new Set(['click', 'type', 'press', 'select', 'drag', 'wait'].map((name) => `browser_${name}`));
/** Tools whose error says what the page has got. */
const INPUT_TOOLS = new Set(['click', 'type', 'press', 'select', 'drag', 'hover', 'scroll', 'upload'].map((name) => `browser_${name}`));
/** Tools that run code or commands of the Agent, which can navigate the page as well as the page itself can. */
const NAVIGATING_TOOLS = new Set(['browser_evaluate', 'browser_cdp', 'browser_debug']);
/** Chrome hands any other URL, such as a mail address, to another program, and the page stays. */
const DOCUMENT_URL = /^(?:https?|about|blob|data|file|filesystem|chrome|chrome-\w+|devtools|view-source):/i;
/** How long a page that asked for another document may show no sign of loading it before that is given up. */
const NAVIGATION_LIMIT_MS = 1_000;
/** Tools that leave the page as it is. */
const READ_TOOLS = new Set(['snapshot', 'screenshot', 'wait', 'console', 'events', 'network', 'frames', 'capabilities', 'report', 'record']
  .map((name) => `browser_${name}`));

interface ChromeRequest extends NetRecord { sessionId?: string }
interface ChromeDocument extends DocumentHandle, InputDocument {}
interface ChromeHandle extends RemoteHandle { objectId: string; sessionId?: string }

export interface RawEvent { seq: number; tabId: number; sessionId?: string; method: string; params: JsonObject }
export interface FrameInfo {
  frameId: string; loaderId: string; parentId?: string; url: string; name?: string; sessionId?: string; origin: string;
  /** The frame is the root of its CDP session: the top document or a cross-site iframe. */
  sessionRoot: boolean;
}

export interface TabState extends BrowserTabState {
  refs: SnapshotRefs;
  events: RawEvent[];
  frameSessions: Map<string, { sessionId: string; parentId?: string }>;
  enabled?: Promise<void>;
  popups: number[];
  controlChanged: number;
  extra: Map<string, unknown>;
  /** The rules from before a change that Chrome has not taken yet. They still answer, and first. */
  replacedRules?: InterceptRule[];
  control?: string;
  pausedMs: number;
  actedAt: number;
  applying?: Promise<void>;
  tracing?: boolean;
  topFrameId?: string;
  topDocument?: ChromeDocument;
}

/** Whether a command to the session of a frame failed because that session, or the whole debugger, is gone. */
const sessionGone = (error: unknown) => error instanceof ProtocolFailure
  && (error.code === 'DEBUGGER_DETACHED' || /session is not attached/.test(error.message));

/** Whether a command failed because the document or the process of its frame went away. */
function frameGone({ sessionId }: FrameInfo, error: unknown) {
  return error instanceof ProtocolFailure && (CONTEXT_GONE.test(error.message) || (sessionId !== undefined && sessionGone(error)));
}

export function fromTargetError(error: TargetError): never {
  return fail(error.code, error.message);
}

export type ParsedTarget =
  | { kind: 'ref'; ref: number; text: string }
  | { kind: 'point'; x: number; y: number }
  | { kind: 'spec'; spec: TargetSpec };

export function parseTarget(target: string): ParsedTarget {
  const text = target.trim();
  const ref = /^@(\d+)$/.exec(text);
  if (ref) return { kind: 'ref', ref: Number(ref[1]), text };
  const point = /^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/.exec(text);
  if (point) return { kind: 'point', x: Number(point[1]), y: Number(point[2]) };
  const syntax = checkSelectorSyntax(text);
  if (syntax) fromTargetError(syntax);
  if (text.startsWith('text="') && text.endsWith('"') && text.length >= 7) {
    return { kind: 'spec', spec: { kind: 'exact', value: text.slice(6, -1) } };
  }
  if (text.startsWith('text=')) return { kind: 'spec', spec: { kind: 'text', value: text.slice(5) } };
  if (text.startsWith('xpath=')) return { kind: 'spec', spec: { kind: 'xpath', value: text.slice(6) } };
  if (text.startsWith('css=')) return { kind: 'spec', spec: { kind: 'css', value: text.slice(4) } };
  return { kind: 'spec', spec: { kind: 'css', value: text } };
}

const BUTTONS = { left: 1, right: 2, middle: 4 } as const;

function stepsForClick(point: { x: number; y: number }, button: 'left' | 'right' | 'middle', clickCount: number, humanlike: boolean, from?: { x: number; y: number }) {
  const steps: InputStep[] = [];
  if (humanlike && from) {
    const count = 14;
    for (let i = 1; i < count; i += 1) {
      const t = i / count;
      const ease = t * t * (3 - 2 * t);
      const bend = Math.sin(Math.PI * t) * 24;
      steps.push({
        method: 'Input.dispatchMouseEvent', delayMs: 8,
        params: { type: 'mouseMoved', x: from.x + (point.x - from.x) * ease + bend, y: from.y + (point.y - from.y) * ease - bend, button: 'none', buttons: 0 },
      });
    }
  }
  steps.push({ method: 'Input.dispatchMouseEvent', params: { type: 'mouseMoved', x: point.x, y: point.y, button: 'none', buttons: 0 } });
  for (let count = 1; count <= clickCount; count += 1) {
    steps.push({
      method: 'Input.dispatchMouseEvent', delayMs: count > 1 ? 40 : undefined,
      params: { type: 'mousePressed', x: point.x, y: point.y, button, buttons: BUTTONS[button], clickCount: count },
    });
    steps.push({
      method: 'Input.dispatchMouseEvent',
      params: { type: 'mouseReleased', x: point.x, y: point.y, button, buttons: 0, clickCount: count },
    });
  }
  return steps;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// A Give-back note can still be in the conversation after its tab state is dropped, so a ref given to a pointer
// is never given out again. These refs have their own range, which keeps the refs of Snapshots short.
let nextPointerRef = 1_000_001;

interface ConnectionLossHooks {
  finalizeRecording?: () => void | Promise<void>;
  cancelPendingRecordingStart?: () => void | Promise<void>;
  freezeReport?: () => void | Promise<void>;
}

interface RecordingHooks {
  isCapturing(tabId: number): boolean;
  recordInput(tabId: number, steps: InputStep[], label?: string): void;
}

export class ChromeDriver implements BrowserDriver {
  readonly broker: BrokerClient;
  private readonly tabs = new Map<number, TabState>();
  private seq = 0;
  private browserConnected = false;
  /** Tabs that this Agent opened with a tool, not a page. */
  readonly ownTabs = new Set<number>();
  private readonly eventWaiters = new Set<() => void>();
  private readonly requestFinishedListeners = new Set<(tabId: number, requestId: string) => void>();
  private readonly connectionLossHooks: ConnectionLossHooks;
  private readonly recordingHooks?: RecordingHooks;

  constructor(broker: BrokerClient, connectionLossHooks: ConnectionLossHooks = {}, recordingHooks?: RecordingHooks) {
    this.connectionLossHooks = connectionLossHooks;
    this.recordingHooks = recordingHooks;
    this.broker = broker;
    broker.on('event', (event) => this.onEvent(event));
  }

  tab(tabId: number): TabState {
    let state = this.tabs.get(tabId);
    if (!state) {
      state = {
        tabId, refs: createSnapshotRefs(() => nextPointerRef++), net: new Map(), console: [], events: [], frameSessions: new Map(),
        navigations: 0, sameDocument: 0, popups: [], controlChanged: 0, pauses: 0, pausedMs: 0, extra: new Map(), rules: [], ruleCounter: 0, windowOpens: 0,
        actedAt: 0, byTool: { navigations: 0, sameDocument: 0 },
      };
      this.tabs.set(tabId, state);
    }
    return state;
  }

  knownTab(tabId: number) { return this.tabs.get(tabId); }

  /** Notes a tool that can change the page. Refuses one that the page cannot answer because of a dialog the Agent does not know of. */
  private beforeTool(name: string, tabId: number) {
    const state = this.tabs.get(tabId);
    if (!state) return;
    if (state.dialog && !state.dialog.told && PAGE_TOOLS.has(name)) {
      state.dialog.told = true;
      const { type, message } = state.dialog;
      fail('ELEMENT_NOT_ACTIONABLE', `A JavaScript dialog (${type}) opened on the page: ${JSON.stringify(message)}. Nothing was done. Answer it with browser_dialog, then retry.`);
    }
    // The page to come has nothing to do with the last action.
    if (name === 'browser_navigate') state.lastReceipt = undefined;
    if (!READ_TOOLS.has(name)) state.actedAt = performance.now();
  }

  /**
   * Runs a tool on the page of a tab. It ends at once when the Person takes over or stops the Agent, whatever it is
   * doing. A pause holds its requests back until Resume.
   */
  async onPage<T>(name: string, tabId: number, run: () => Promise<T>): Promise<T> {
    // A script watches for itself and says where it stopped.
    if (name === 'browser_run' || !(PAGE_TOOLS.has(name) || name === 'browser_navigate')) return this.onDocument(name, tabId, run);
    const call = new ToolCall();
    const watch = this.watchControl(tabId, { allowPause: true });
    void watch.failed.catch((error: ProtocolFailure) => {
      if (isControlError(error) || WATCHING_TOOLS.has(name)) call.end(error);
    });
    try {
      return await Promise.race([this.broker.inCall(call, () => this.onDocument(name, tabId, run)), call.ended]);
    } catch (error) {
      if (isControlError(error)) call.end(error);
      const reason = call.error ?? error;
      throw INPUT_TOOLS.has(name) ? await call.told(reason) : reason;
    } finally {
      watch.dispose();
    }
  }

  /** A clock that stands still while the Agent is paused. */
  time({ pausedAt, pausedMs }: TabState) {
    return (pausedAt ?? performance.now()) - pausedMs;
  }

  /** For waits that send no request: throws once the call has ended or the pause is too long. */
  goOn({ pausedAt }: TabState) {
    const call = this.broker.toolCall;
    if (call?.error) throw call.error;
    if (pausedAt !== undefined && performance.now() - Math.max(pausedAt, call?.startedAt ?? 0) >= PAUSE_TIMEOUT_MS) {
      fail('AGENT_PAUSED_TIMEOUT', `The human paused the agent and did not resume within ${PAUSE_TIMEOUT_MS} ms.`);
    }
  }

  /** Waits for Resume. */
  async resumed(state: TabState) {
    do {
      this.goOn(state);
      await sleep(25);
    } while (state.pausedAt !== undefined);
    this.goOn(state);
  }

  /** If the document or frame of a tool goes away meanwhile, it fails with that instead of Chrome's own words. */
  private async onDocument<T>(name: string, tabId: number, run: () => Promise<T>): Promise<T> {
    this.beforeTool(name, tabId);
    const before = this.tabs.get(tabId);
    // A page that is leaving because of the last action is not the one the tool is meant for.
    if (before?.lastReceipt && PAGE_TOOLS.has(name)) await this.leftPage(before);
    const mark = this.seq;
    const navigates = before !== undefined && NAVIGATING_TOOLS.has(name);
    if (navigates) before.navigator = { name, running: (before.navigator?.running ?? 0) + 1, endedAt: 0 };
    try {
      return await run();
    } catch (error) {
      const state = this.tabs.get(tabId);
      if (state && error instanceof ProtocolFailure && error.code === 'CDP_ERROR' && CONTEXT_GONE.test(error.message)) {
        const left = () => state.events.some(({ seq, method }) => seq > mark && /^Page\.frame(Navigated|Detached)$/.test(method));
        await this.until(250, left);
        if (left()) {
          fail('PAGE_NAVIGATED', 'The page or one of its frames navigated while the tool was at work, so part of it may have been done. Take a browser_snapshot to see the page before you go on.');
        }
      }
      throw error;
    } finally {
      if (navigates && before.navigator) {
        before.navigator.running -= 1;
        before.navigator.endedAt = performance.now();
      }
    }
  }

  /** Whether a document that was asked for can still come. */
  leaving(state: TabState) {
    if (!state.navigating) return false;
    const loading = [...state.net.values()].some(({ type, finishedAt }) => type === 'Document' && finishedAt === undefined);
    if (!loading && performance.now() - state.navigating.at >= NAVIGATION_LIMIT_MS) state.navigating = undefined;
    return state.navigating !== undefined;
  }

  /** The tool that can have asked for a navigation now. What its code started, such as a step in the history, can begin after it. */
  private navigator({ navigator }: TabState) {
    return navigator && (navigator.running > 0 || performance.now() - navigator.endedAt < NAVIGATION_START_MS) ? navigator.name : undefined;
  }

  private navigated(state: TabState, kind: keyof NavigationCount, url: string) {
    const tool = kind === 'navigations' && state.navigating ? state.navigating.tool : this.navigator(state);
    state[kind] += 1;
    if (!tool) {
      state.wentTo = url;
      return;
    }
    state.byTool[kind] += 1;
    state.byTool.name = tool;
  }

  /** Waits for the document that the page asked for, up to 1 s from when it asked. */
  async leftPage(state: TabState) {
    if (!state.navigating) return;
    const { at: since } = state.navigating;
    await this.until(since + NAVIGATION_LIMIT_MS - performance.now(), () => state.navigating === undefined
      || (this.inFlight(state) === 0 && performance.now() - since >= NAVIGATION_START_MS));
  }

  private onEvent(event: AgentEvent) {
    switch (event.type) {
      case 'extension':
        if (!event.connected) this.connectionLost();
        else this.browserConnected = true;
        break;
      case 'cdp': this.onCdp(event.tabId, event.sessionId, event.method, event.params); break;
      case 'debugger-attached': {
        const state = this.tabs.get(event.tabId);
        if (state) { state.enabled = undefined; state.watcher = undefined; state.topDocument = undefined; state.frameSessions.clear(); void this.reapply(state); }
        break;
      }
      case 'debugger-detached': {
        const state = this.tabs.get(event.tabId);
        if (state) {
          state.enabled = undefined;
          state.watcher = undefined;
          // Nobody tells what becomes of the page until the debugger is back.
          state.topDocument = undefined;
          state.navigating = undefined;
          state.frameSessions.clear();
          state.tracing = false;
        }
        break;
      }
      case 'tab-removed':
      case 'tab-closed': this.tabs.delete(event.tabId); break;
      case 'control':
        for (const tab of event.space.tabs) {
          const state = this.tabs.get(tab.tabId);
          if (!state) continue;
          const returned = event.space.control === 'AGENT_CONTROL' && state.control !== undefined && state.control !== 'AGENT_CONTROL';
          state.control = event.space.control;
          if (state.control === 'AGENT_PAUSED') {
            if (state.pausedAt === undefined) state.pauses += 1;
            state.pausedAt ??= performance.now();
          } else if (state.pausedAt !== undefined) {
            state.pausedMs += performance.now() - state.pausedAt;
            state.pausedAt = undefined;
          }
          // Emulation and interception are lifted while the Person drives; put them back when control returns.
          if (returned) void this.reapply(state);
        }
        break;
      default: break;
    }
  }

  private connectionLost() {
    this.tabs.clear();
    if (!this.browserConnected) return;
    this.browserConnected = false;
    const { cancelPendingRecordingStart, finalizeRecording, freezeReport } = this.connectionLossHooks;
    // Freeze the evidence before draining recordings, whose captions can read the report.
    for (const hook of [cancelPendingRecordingStart, freezeReport, finalizeRecording]) {
      if (hook) void (async () => hook())().catch((error) => console.warn('Browser disconnect cleanup failed', error));
    }
  }

  private requireCurrent(state: TabState) {
    if (this.tabs.get(state.tabId) !== state) fail('EXTENSION_NOT_CONNECTED', 'The browser connection was lost.');
  }

  onControl(listener: (space: SpaceSummary) => void) {
    this.broker.on('event', (event) => { if (event.type === 'control') listener(event.space); });
  }

  /** Watches the Space holding this tab, including control changes during a run with no pending browser request. */
  watchControl(tabId: number, options: { spaceId?: number; allowPause: boolean }): { failed: Promise<never>; dispose: () => void } {
    const run = this.broker.runContext;
    const spaceId = options.spaceId ?? run?.spaceId;
    const { allowPause } = options;
    let listener!: (event: AgentEvent) => void;
    const failed = new Promise<never>((_, reject) => {
      listener = (event) => {
        if (event.type === 'extension' && !event.connected) {
          reject(new ProtocolFailure({ code: 'EXTENSION_NOT_CONNECTED', message: 'The browser connection was lost.' }));
        } else if (event.type === 'control'
          && (spaceId === undefined ? event.space.tabs.some((tab) => tab.tabId === tabId) : event.space.spaceId === spaceId)
          && event.space.control !== 'AGENT_CONTROL' && !(allowPause && event.space.control === 'AGENT_PAUSED')) {
          reject(new ProtocolFailure({
            code: event.space.control === 'STOPPED' ? 'STOPPED' : 'USER_IN_CONTROL',
            message: 'The Person took control of this Space. Stop and wait for control to return.',
          }));
        } else if (event.type === 'tab-closed' && event.tabId === tabId) {
          reject(new ProtocolFailure({ code: event.code ?? 'TAB_CLOSED', message: event.reason ?? `Tab ${tabId} closed.` }));
        } else if (event.type === 'tab-removed' && event.tabId === tabId && (spaceId === undefined || event.spaceId === spaceId)) {
          reject(new ProtocolFailure({ code: 'TAB_NOT_IN_SPACE', message: event.reason }));
        } else if (event.type === 'space-closed' && (spaceId === undefined || event.spaceId === spaceId)) {
          reject(new ProtocolFailure({ code: 'SPACE_CLOSED', message: event.reason ?? 'The Space closed.' }));
        }
      };
      this.broker.on('event', listener);
    });
    failed.catch(() => undefined);
    return { failed, dispose: () => { this.broker.off('event', listener); } };
  }

  private onCdp(tabId: number, sessionId: string | undefined, method: string, params: JsonObject) {
    if (method === 'Page.screencastFrame' && this.recordingHooks?.isCapturing(tabId)) return;
    const state = this.tab(tabId);
    this.seq += 1;
    for (const wake of this.eventWaiters) wake();
    state.events.push({ seq: this.seq, tabId, sessionId, method, params });
    if (state.events.length > EVENT_LIMIT) state.events.shift();
    const p = params as Record<string, any>;
    switch (method) {
      case 'Network.requestWillBeSent': {
        const record: ChromeRequest = {
          id: p.requestId, sessionId, method: p.request.method, url: p.request.url, type: p.type,
          startedAt: performance.now(), startedMs: Date.now(), headers: p.request.headers, postData: p.request.postData,
          hasPostData: p.request.hasPostData,
        };
        if (p.redirectResponse) {
          const previous = state.net.get(p.requestId);
          if (previous) {
            previous.status = p.redirectResponse.status;
            previous.statusText = p.redirectResponse.statusText;
            previous.responseHeaders = p.redirectResponse.headers;
            previous.finishedAt = performance.now();
            previous.ms = Math.round(previous.finishedAt - previous.startedAt);
          }
          state.net.delete(p.requestId);
          state.net.set(`${p.requestId}#${performance.now()}`, previous ?? record);
        }
        state.net.set(p.requestId, record);
        while (state.net.size > NETWORK_LIMIT) state.net.delete(state.net.keys().next().value!);
        break;
      }
      case 'Network.responseReceived': {
        const record = state.net.get(p.requestId);
        if (record) {
          record.status = p.response.status; record.mimeType = p.response.mimeType;
          record.statusText = p.response.statusText;
          record.responseHeaders = p.response.headers; record.respondedAt = performance.now();
          record.type = p.type ?? record.type;
          record.ms = Math.round(performance.now() - record.startedAt);
        }
        break;
      }
      case 'Network.loadingFinished':
      case 'Network.loadingFailed': {
        const { requestId } = p;
        const record = state.net.get(requestId);
        if (record) {
          const failed = method === 'Network.loadingFailed';
          if (failed) record.failure = p.errorText ?? 'failed';
          record.finishedAt = performance.now();
          if (failed) record.ms = Math.round(record.finishedAt - record.startedAt);
          else record.ms ??= Math.round(record.finishedAt - record.startedAt);
        }
        if (typeof requestId === 'string') {
          for (const listener of this.requestFinishedListeners) listener(tabId, requestId);
        }
        break;
      }
      case 'Runtime.consoleAPICalled':
        this.log(state, {
          kind: 'console', level: String(p.type),
          text: (p.args as { value?: unknown; description?: string; unserializableValue?: string }[])
            .map((arg) => (arg.value !== undefined ? String(arg.value) : arg.description ?? arg.unserializableValue ?? '')).join(' '),
          stack: p.stackTrace,
        });
        break;
      case 'Runtime.exceptionThrown':
        this.log(state, {
          kind: 'exception', level: 'error',
          text: p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text ?? 'Exception',
          stack: p.exceptionDetails?.stackTrace, url: p.exceptionDetails?.url,
        });
        break;
      case 'Log.entryAdded':
        this.log(state, { kind: 'log', level: String(p.entry.level), text: String(p.entry.text), url: p.entry.url, stack: p.entry.stackTrace });
        break;
      case 'Page.frameNavigated':
        if (!p.frame.parentId && sessionId === undefined) {
          state.refs.clear();
          this.navigated(state, 'navigations', `${p.frame.url}${p.frame.urlFragment ?? ''}`);
          this.setTopDocument(state, p.frame);
          state.watcher = undefined;
          state.navigating = undefined;
        }
        break;
      // The page reports the first two before it answers the next command, so an action cannot miss them.
      case 'Page.frameScheduledNavigation':
      case 'Page.frameRequestedNavigation':
      case 'Page.frameStartedNavigating':
        if (sessionId === undefined && p.frameId === state.topFrameId && DOCUMENT_URL.test(p.url)) {
          state.navigating ??= { at: performance.now(), tool: this.navigator(state) };
        }
        break;
      case 'Page.frameStoppedLoading':
        if (sessionId === undefined && p.frameId === state.topFrameId) state.navigating = undefined;
        break;
      case 'Page.navigatedWithinDocument':
        if (sessionId === undefined && p.frameId === (state.topFrameId ?? p.frameId)) this.navigated(state, 'sameDocument', p.url);
        break;
      case 'Page.javascriptDialogOpening':
        state.dialog = { type: p.type, message: p.message, defaultPrompt: p.defaultPrompt, url: p.url };
        break;
      case 'Page.javascriptDialogClosed': state.dialog = undefined; break;
      case 'Page.windowOpen': state.windowOpens += 1; break;
      case 'Debugger.paused': state.extra.set('paused', { callFrames: p.callFrames, reason: p.reason }); break;
      case 'Debugger.resumed': state.extra.delete('paused'); break;
      case 'Fetch.requestPaused': void this.onPaused(state, sessionId, p); break;
      case 'Target.attachedToTarget':
        if (p.targetInfo?.type === 'iframe' && typeof p.sessionId === 'string') {
          state.frameSessions.set(String(p.targetInfo.targetId), { sessionId: p.sessionId, parentId: p.targetInfo.parentFrameId });
          if (state.rules.length) {
            void this.cdp(state.tabId, 'Fetch.enable', { patterns: state.rules.map((rule) => ({ urlPattern: rule.urlPattern, requestStage: 'Request' })) }, p.sessionId).catch(() => undefined);
          }
        }
        break;
      case 'Target.detachedFromTarget':
        for (const [frame, session] of state.frameSessions) if (session.sessionId === p.sessionId) state.frameSessions.delete(frame);
        break;
      default: break;
    }
  }

  private async onPaused(state: TabState, sessionId: string | undefined, p: Record<string, any>) {
    const rule = matchRule([...state.replacedRules ?? [], ...state.rules], p.request.url);
    const send = (method: string, params: JsonObject) => this.cdp(state.tabId, method, params, sessionId).catch(() => undefined);
    if (p.responseStatusCode !== undefined || p.responseErrorReason !== undefined) {
      await send('Fetch.continueResponse', { requestId: p.requestId });
    } else if (!rule) {
      await send('Fetch.continueRequest', { requestId: p.requestId });
    } else if (rule.block) {
      await send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'BlockedByClient' });
    } else {
      const headers = { ...(rule.contentType ? { 'Content-Type': rule.contentType } : {}), ...rule.headers };
      await send('Fetch.fulfillRequest', {
        requestId: p.requestId, responseCode: rule.status ?? 200,
        responseHeaders: Object.entries(headers).map(([name, value]) => ({ name, value })),
        body: Buffer.from(rule.body ?? '').toString('base64'),
      });
    }
  }

  /** One change of a tab's emulation or interception after the other, so that no two of them mix in Chrome. */
  private inTurn(state: TabState, work: () => Promise<void>): Promise<void> {
    const done = (state.applying ?? Promise.resolve()).then(work);
    state.applying = done.catch(() => undefined);
    return done;
  }

  /** Sends the emulation and interception the tab should have, to the tab and each cross-site frame. */
  reapply(state: TabState): Promise<void> {
    if (!state.emulation && !state.rules.length) return Promise.resolve();
    return this.inTurn(state, async () => {
      this.requireCurrent(state);
      await this.ensureTab(state.tabId);
      await this.applyEmulation(state);
      await this.applyRules(state);
    }).catch(() => undefined);
  }

  /**
   * Changes the emulation or interception of a tab. The browser can refuse it, most likely because the Person has just
   * taken over. Then what was there before comes back with control.
   */
  changeSettings(state: TabState, change: () => Partial<Pick<TabState, 'emulation' | 'rules'>>): Promise<void> {
    return this.inTurn(state, async () => {
      const before = { emulation: state.emulation, rules: state.rules };
      const next = change();
      const apply = async (refused?: Emulation) => {
        if ('emulation' in next) await this.applyEmulation(state, refused);
        if ('rules' in next) await this.applyRules(state);
      };
      Object.assign(state, next);
      state.replacedRules = before.rules;
      try {
        await apply();
      } catch (error) {
        Object.assign(state, before);
        // Chrome may have taken a part of it. The next change waits until that is undone.
        await apply(next.emulation).catch(() => undefined);
        throw error;
      } finally {
        state.replacedRules = undefined;
      }
    });
  }

  private async applyEmulation(state: TabState, refused?: Emulation) {
    for (const { method, params } of emulationCommands(state.emulation, refused)) {
      this.requireCurrent(state);
      await this.cdp(state.tabId, method, params);
    }
  }

  private async applyRules(state: TabState) {
    const [method, params]: [string, JsonObject] = state.rules.length
      ? ['Fetch.enable', { patterns: state.rules.map((rule) => ({ urlPattern: rule.urlPattern, requestStage: 'Request' })) }]
      : ['Fetch.disable', {}];
    this.requireCurrent(state);
    await this.cdp(state.tabId, method, params);
    for (const [frameId, frame] of [...state.frameSessions]) {
      this.requireCurrent(state);
      await this.cdp(state.tabId, method, params, frame.sessionId).catch(async (error: unknown) => {
        const listed = () => state.frameSessions.get(frameId) === frame;
        if (sessionGone(error)) {
          // Only the frame, or the debugger of the whole tab? Then this fails too.
          await this.cdp(state.tabId, method, params);
          if (listed()) state.frameSessions.delete(frameId);
        } else if (listed()) {
          throw error;
        }
      });
    }
  }

  private setTopDocument(state: TabState, { id, loaderId }: { id: string; loaderId: string }) {
    state.topFrameId = id;
    state.topDocument = { frameId: id, loaderId } as ChromeDocument;
  }

  /** Asks which documents the tab's own process holds. A document that came while Chrome answered is newer than the answer. */
  private async frameTree(state: TabState) {
    const { navigations } = state;
    const { frameTree } = await this.cdp<any>(state.tabId, 'Page.getFrameTree');
    if (state.navigations === navigations) this.setTopDocument(state, frameTree.frame);
    return frameTree;
  }

  private log(state: TabState, entry: Omit<ConsoleEntry, 'seq'>) {
    this.seq += 1;
    state.console.push({ seq: this.seq, ...entry });
    if (state.console.length > CONSOLE_LIMIT) state.console.shift();
  }

  async cdp<T = any>(tabId: number, method: string, params: JsonObject = {}, sessionId?: string, deadlineMs?: number): Promise<T> {
    return this.broker.request<T>('cdp', { tabId, method, params, sessionId, ...(deadlineMs ? { deadlineMs } : {}) });
  }

  ensureTab(tabId: number) {
    const state = this.tab(tabId);
    state.enabled ??= (async () => {
      // Accessibility is switched on with the others so the page layout settles before the first action.
      await Promise.all([...['Page', 'Network', 'Log', 'DOM'].map((domain) => this.cdp(tabId, `${domain}.enable`)), this.frameTree(state)]);
      this.requireCurrent(state);
      await this.cdp(tabId, 'Accessibility.getFullAXTree', { depth: 0 }).catch(() => undefined);
      this.requireCurrent(state);
      await this.cdp(tabId, 'Runtime.enable');
      this.requireCurrent(state);
    })().catch((error) => { state.enabled = undefined; throw error; });
    return state.enabled.then(() => state);
  }

  navigate(options: NavigateOptions) {
    return this.broker.request<JsonObject>('tabs.navigate', options, Math.max(60_000, options.timeoutMs + 5_000));
  }

  async evaluateForTool(tabId: number, code: string, { frameId, awaitPromise, deadlineMs }: Pick<EvaluateOptions, 'frameId' | 'deadlineMs'> & { awaitPromise: boolean }) {
    const reply = await this.broker.request<{
      result?: { value?: unknown; unserializableValue?: string };
      exceptionDetails?: unknown;
    }>('cdp', {
      tabId, method: 'Runtime.evaluate', frameId, deadlineMs, evaluate: true,
      params: {
        expression: code, awaitPromise,
        ...(deadlineMs === undefined ? {} : { timeout: deadlineMs }),
      },
    }, Math.max(60_000, (deadlineMs ?? 45_000) + 5_000));
    return reply.exceptionDetails === undefined
      ? reply.result?.value ?? reply.result?.unserializableValue ?? null
      : { exceptionDetails: reply.exceptionDetails };
  }

  async evaluate<T = unknown>(tabId: number, code: string, options: {
    frameId?: string; sessionId?: string; awaitPromise?: boolean; byValue?: boolean; json?: boolean; deadlineMs?: number;
  } = {}) {
    const reply = await this.broker.request<any>('cdp', {
      tabId, method: 'Runtime.evaluate', frameId: options.frameId, sessionId: options.frameId ? undefined : options.sessionId, evaluate: options.byValue === false ? undefined : true, deadlineMs: options.deadlineMs,
      params: { expression: code, returnByValue: options.byValue ?? true, awaitPromise: options.awaitPromise ?? false, objectGroup: 'bp' },
    });
    if (reply.exceptionDetails) {
      const description = reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text ?? 'The page script failed.';
      fail('BAD_REQUEST', String(description).split('\n')[0]);
    }
    if (options.byValue === false) {
      // Processes number their objects alike, so in another session this one would be some other object.
      // An extension from before this answer had `frameSession` does not say where the frame is.
      if (reply.frameSession !== undefined && reply.frameSession !== (options.sessionId ?? null)) {
        fail('CDP_ERROR', 'Cannot find context: the frame moved to another process.');
      }
      return reply.result as T;
    }
    if (options.json && reply.result?.unserializableValue === '-0') return 0 as T;
    if (options.json && ['NaN', 'Infinity', '-Infinity'].includes(reply.result?.unserializableValue)) return null as T;
    return reply.result?.value as T;
  }

  async callOn<T = unknown>(tabId: number, objectId: string, fn: string, args: unknown[] = [], sessionId?: string, byValue = true, deadlineMs?: number) {
    const reply = await this.cdp<any>(tabId, 'Runtime.callFunctionOn', {
      objectId, functionDeclaration: fn, arguments: args.map((value) => ({ value: value as never })), returnByValue: byValue, awaitPromise: true,
    }, sessionId, deadlineMs);
    if (reply.exceptionDetails) fail('BAD_REQUEST', String(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text).split('\n')[0]);
    return (byValue ? reply.result?.value : reply.result) as T;
  }

  async evaluateHandle(tabId: number, code: string, sandbox?: string): Promise<RemoteHandle> {
    if (sandbox === undefined) return this.evaluate<ChromeHandle>(tabId, code, { byValue: false });
    const frameId = this.tab(tabId).topFrameId ?? (await this.frames(tabId))[0].frameId;
    const { executionContextId } = await this.cdp<{ executionContextId: number }>(tabId, 'Page.createIsolatedWorld', {
      frameId, worldName: sandbox,
    });
    const { result } = await this.cdp<{ result: ChromeHandle }>(tabId, 'Runtime.evaluate', {
      contextId: executionContextId, expression: code,
    });
    return result;
  }

  callFunction<T = unknown>(tabId: number, handle: RemoteHandle, fn: string, args?: unknown[], options: CallOptions = {}) {
    const target = handle as ChromeHandle;
    const call = () => this.callOn<T>(tabId, target?.objectId, fn, args, target?.sessionId, true, options.deadlineMs);
    return options.outsideRun ? this.broker.outsideRun(call) : call();
  }

  async callFunctionHandle(tabId: number, handle: RemoteHandle, fn: string, args: unknown[]): Promise<RemoteHandle> {
    const { objectId, sessionId } = handle as ChromeHandle;
    const result = await this.callOn<{ objectId: string }>(tabId, objectId, fn, args, sessionId, false);
    return { objectId: result.objectId, sessionId } as ChromeHandle;
  }

  releaseHandle(tabId: number, handle: RemoteHandle) {
    const { objectId, sessionId } = handle as ChromeHandle;
    return this.cdp(tabId, 'Runtime.releaseObject', { objectId }, sessionId);
  }

  isDocumentGone(error: unknown) {
    return error instanceof Error && CONTEXT_GONE.test(error.message);
  }

  /** Waits for the next raw CDP event of a method on the tab, after this call. */
  async waitForEvent(tabId: number, method: string, timeoutMs: number, signal?: AbortSignal): Promise<JsonObject> {
    const state = this.tab(tabId);
    const mark = this.seq;
    const deadline = this.time(state) + timeoutMs;
    for (;;) {
      signal?.throwIfAborted();
      this.goOn(state);
      this.requireCurrent(state);
      const found = state.events.find((event) => event.seq > mark && event.method === method);
      if (found) return found.params;
      if (this.time(state) > deadline) fail('TIMEOUT', `Chrome did not report ${method} in time.`);
      await sleep(25);
    }
  }

  get eventMark() { return this.seq; }

  async spaceOfTab(tabId: number) {
    const { spaces } = await this.broker.request<{ spaces: SpaceSummary[] }>('spaces.list', {});
    return spaces.find((space) => space.tabs.some((tab) => tab.tabId === tabId));
  }

  async pageState(tabId: number) {
    const info = await this.evaluate<{ url: string; title: string }>(tabId, '({url: location.href, title: document.title})');
    return info;
  }

  async frames(tabId: number): Promise<FrameInfo[]> {
    const state = await this.ensureTab(tabId);
    const out: FrameInfo[] = [];
    const walk = (node: any, sessionId: string | undefined, parentId: string | undefined, root: boolean) => {
      const frame = node.frame;
      // A frame that has just moved to another process can still be in the list of the page's own.
      const before = out.findIndex(({ frameId }) => frameId === frame.id);
      if (before > 0) out.splice(before, 1);
      out.push({
        frameId: frame.id, loaderId: frame.loaderId, parentId: parentId ?? frame.parentId, url: frame.url, name: frame.name,
        origin: frame.securityOrigin ?? new URL(frame.url, 'about:blank').origin, sessionId, sessionRoot: root,
      });
      for (const child of node.childFrames ?? []) walk(child, sessionId, frame.id, false);
    };
    walk(await this.frameTree(state), undefined, undefined, true);
    const done = new Set<string>();
    // Cross-site frames are separate sessions and appear only in their own trees.
    for (let round = 0; round < 10; round += 1) {
      let added = false;
      for (const [frameId, entry] of state.frameSessions) {
        if (done.has(frameId)) continue;
        done.add(frameId);
        added = true;
        try {
          const child = await this.cdp<any>(tabId, 'Page.getFrameTree', {}, entry.sessionId);
          walk(child.frameTree, entry.sessionId, entry.parentId, true);
        } catch { /* the frame detached */ }
      }
      if (!added) break;
    }
    return out;
  }

  /** The tool reply includes Chrome session IDs for callers of browser_cdp. */
  async listFrames(tabId: number) {
    const state = await this.ensureTab(tabId);
    const all = await this.frames(tabId);
    const frames = await Promise.all(all.map(async (frame) => {
      let owner: string | undefined;
      let ownerElement: string | undefined;
      let name = frame.name ?? '';
      if (frame.parentId) {
        const parent = all.find((item) => item.frameId === frame.parentId);
        try {
          const found = await this.cdp<{ backendNodeId: number }>(tabId, 'DOM.getFrameOwner', { frameId: frame.frameId }, parent?.sessionId);
          const described = await this.cdp<any>(tabId, 'DOM.describeNode', { backendNodeId: found.backendNodeId }, parent?.sessionId);
          const attrs: string[] = described.node.attributes ?? [];
          const attr = (key: string) => { const at = attrs.indexOf(key); return at >= 0 ? attrs[at + 1] : undefined; };
          owner = `@${state.refs.allocate(parent?.sessionId ?? '', found.backendNodeId, 'iframe', '')}`;
          name = name || attr('name') || attr('id') || '';
          ownerElement = `iframe${attr('id') ? `#${attr('id')}` : ''}${attr('name') ? `[name="${attr('name')}"]` : ''}`;
        } catch { /* the frame is going away */ }
      }
      return {
        frameId: frame.frameId, ...(frame.parentId ? { parentFrameId: frame.parentId } : {}), ...(frame.sessionId ? { sessionId: frame.sessionId } : {}),
        name, url: frame.url, ...(owner ? { owner, ownerElement } : {}),
      };
    }));
    return this.mask({ frames });
  }

  pointerRef(target: ElementPointerTarget) {
    return `@${this.tab(target.tabId).refs.allocatePointer(target)}`;
  }

  /** The documents to search for a target: top first, then up to 50 frames of its process, then cross-site frames. */
  private searchOrder(all: FrameInfo[]): FrameInfo[] {
    const [top, ...rest] = all;
    return [top, ...rest.filter((frame) => !frame.sessionId).slice(0, SEARCHED_FRAMES), ...rest.filter((frame) => frame.sessionId)];
  }

  /**
   * Maps points of a frame's viewport into the top viewport, through the frame's 2D transform. Chrome reports an
   * iframe's content quad in the coordinates of the process that renders it, so quads are joined only across
   * cross-site boundaries.
   */
  async toTopPoints(tabId: number, frame: FrameInfo, all: FrameInfo[], points: Point[]): Promise<Point[]> {
    if (!frame.parentId) return points;
    const parent = all.find((item) => item.frameId === frame.parentId);
    if (!parent) return points;
    const owner = await this.cdp<{ backendNodeId: number }>(tabId, 'DOM.getFrameOwner', { frameId: frame.frameId }, parent.sessionId);
    // Not DOM.getContentQuads, which includes the border and padding.
    const { model: { content: quad } } = await this.cdp<{ model: { content: number[] } }>(tabId, 'DOM.getBoxModel', { backendNodeId: owner.backendNodeId }, parent.sessionId);
    const [width, height] = await this.evaluate<[number, number]>(tabId, '[innerWidth, innerHeight]', { frameId: frame.frameId });
    const [x0, y0, x1, y1, , , x3, y3] = quad;
    const mapped = points.map(({ x, y }) => ({
      x: x0 + (x1 - x0) * x / width + (x3 - x0) * y / height,
      y: y0 + (y1 - y0) * x / width + (y3 - y0) * y / height,
    }));
    const root = parent.sessionId === undefined ? undefined
      : all.find((item) => item.sessionRoot && item.sessionId === parent.sessionId);
    return root ? this.toTopPoints(tabId, root, all, mapped) : mapped;
  }

  async resolve(tabId: number, targetText: string, options: { force?: boolean; dropTarget?: boolean } = {}): Promise<Resolved> {
    const state = await this.ensureTab(tabId);
    const parsed = parseTarget(targetText);
    if (parsed.kind === 'point') {
      return { point: { x: parsed.x, y: parsed.y }, desc: `point ${parsed.x},${parsed.y}`, disabled: false, tag: 'point', inFrame: false };
    }
    let objectId: string | undefined;
    let sessionId: string | undefined;
    let frame: FrameInfo | undefined;
    const find = (spec: TargetSpec, frame?: FrameInfo) => this.evaluate<any>(tabId, expression(findElements, [spec], fieldDeps),
      { frameId: frame?.frameId, sessionId: frame?.sessionId, byValue: false })
      .then((result) => ({ result }), (error: unknown) => ({ result: undefined, error }));
    // The page's own document is nearly always searched, so ask without waiting for the frames.
    const [all, topFind] = await Promise.all([this.frames(tabId), parsed.kind === 'spec' ? find(parsed.spec) : undefined]);
    let check: Actionable | undefined;
    const checkArgs: [boolean, boolean] = [options.force ?? false, options.dropTarget ?? false];
    if (parsed.kind === 'ref') {
      const entry = state.refs.get(parsed.ref);
      if (!entry) fromTargetError(staleRef(parsed.text));
      if (entry.loaderId !== undefined) {
        frame = all.find((item) => item.frameId === entry.frameId && item.loaderId === entry.loaderId);
        if (!frame) fromTargetError(staleRef(parsed.text));
        sessionId = frame.sessionId;
      } else sessionId = entry.sessionId || undefined;
      try {
        const node = await this.cdp<any>(tabId, 'DOM.resolveNode', { backendNodeId: entry.backendNodeId, objectGroup: 'bp' }, sessionId);
        objectId = node.object?.objectId;
        const described = await this.cdp<any>(tabId, 'DOM.describeNode', { backendNodeId: entry.backendNodeId }, sessionId);
        frame ??= all.find((item) => item.frameId === entry.frameId) ?? all.find((item) => item.frameId === described.node?.frameId)
          ?? (sessionId ? all.find((item) => item.sessionId === sessionId && item.sessionRoot) : all[0]);
      } catch {
        fromTargetError(staleRef(parsed.text));
      }
      if (!objectId) fromTargetError(staleRef(parsed.text));
    } else {
      type Matches = { total: number; visibleCount: number; info: MatchInfo[]; check?: Actionable };
      const found: { frame: FrameInfo; matches: Matches; first: Promise<{ objectId?: string } | undefined> }[] = [];
      let lostFrame = false;
      for (const candidate of this.searchOrder(all)) {
        const { result, error }: { result?: any; error?: unknown } = candidate === all[0] ? topFind! : await find(parsed.spec, candidate);
        if (error instanceof ProtocolFailure && /SyntaxError|XPath|not a valid selector|Evaluation|expression|is not a valid/i.test(error.message)) {
          fail('BAD_REQUEST', `${targetText} is not a valid target: ${error.message}`);
        }
        // Searching on would end in "no element matched", which nobody knows.
        if (candidate === all[0] && error instanceof ProtocolFailure && CONTEXT_GONE.test(error.message)) throw error;
        lostFrame ||= frameGone(candidate, error);
        if (!result?.objectId) { continue; }
        const matches = this.callOn<Matches>(tabId, result.objectId, declaration(checkMatches, { actionability, elementState, ...fieldDeps }),
          [all.length === 1, ...checkArgs], candidate.sessionId);
        // Visible matches come first, so the first one is the target if there is only one.
        const first = this.callOn<{ objectId?: string }>(tabId, result.objectId, 'function() { return this[0]; }', [], candidate.sessionId, false)
          .catch(() => undefined);
        const answer = await matches.catch((reason: unknown) => {
          // What was in a frame that is gone is not there any more. The page around it is.
          if (candidate === all[0] || !frameGone(candidate, reason)) throw reason;
          lostFrame = true;
        });
        if (answer?.total) found.push({ frame: candidate, matches: answer, first });
      }
      const withVisible = found.filter(({ matches }) => matches.visibleCount > 0);
      const pool = withVisible.length ? withVisible : found;
      const total = pool.reduce((sum, { matches }) => sum + (withVisible.length ? matches.visibleCount : matches.total), 0);
      if (!total && lostFrame) fail('PAGE_NAVIGATED', `A frame of the page navigated during the search for ${targetText}, which is nowhere else. Nothing was done; retry is safe.`);
      if (!total) fromTargetError(notFoundTarget(targetText));
      if (total > 1) {
        const candidates = pool.flatMap(({ matches }) => matches.info.filter((info) => !withVisible.length || info.visible));
        const sized = candidates.length >= total ? candidates : [...candidates, ...Array.from({ length: total - candidates.length }, () => ({ role: 'element', field: false, password: false, containsField: false, visible: true }))];
        fromTargetError(ambiguousTarget(targetText, sized));
      }
      const [hit] = pool;
      objectId = (await hit.first)?.objectId;
      if (!objectId) fromTargetError(removedTarget());
      check = hit.matches.check;
      frame = hit.frame;
      sessionId = hit.frame.sessionId;
    }
    check ??= await this.callOn<Actionable>(tabId, objectId!, declaration(actionability, { elementState, ...fieldDeps }), checkArgs, sessionId)
      .catch((): undefined => undefined);
    if (!check || check.removed) fromTargetError(removedTarget());
    if (check.coveredBy) fromTargetError(coveredTarget(check.coveredBy));
    const { x, y, width, height } = check.box;
    const inFrame = [{ x: check.x, y: check.y }, { x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height }];
    const [point, ...corners] = frame ? await this.toTopPoints(tabId, frame, all, inFrame) : inFrame;
    const left = Math.min(...corners.map((corner) => corner.x));
    const top = Math.min(...corners.map((corner) => corner.y));
    return {
      point, desc: check.desc,
      ...(frame ? { document: { frameId: frame.frameId, loaderId: frame.loaderId, ...(frame.sessionId ? { sessionId: frame.sessionId } : {}) } as ChromeDocument } : {}),
      handle: { objectId, sessionId } as ChromeHandle, disabled: check.disabled, tag: check.tag, inFrame: check.inFrame || !!frame?.parentId,
      toggles: check.toggles, aria: check.aria, hidden: check.hidden, password: check.password,
      box: {
        x: left, y: top,
        width: Math.max(...corners.map((corner) => corner.x)) - left, height: Math.max(...corners.map((corner) => corner.y)) - top,
      },
    };
  }

  async snapshot(tabId: number, options: { scope: 'viewport' | 'full_page'; maxLines?: number; root?: string }) {
    const state = await this.ensureTab(tabId);
    let rootHandle: string | undefined = options.root;
    const captures = new Map<string, Promise<any>>();
    const capture = (sessionId: string | undefined) => {
      const key = sessionId ?? '';
      if (!captures.has(key)) {
        captures.set(key, this.cdp<any>(tabId, 'DOMSnapshot.captureSnapshot', { computedStyles: [], includeDOMRects: true }, sessionId).catch(() => undefined));
      }
      return captures.get(key)!;
    };
    const readAx = (params: JsonObject, sessionId?: string) => this.cdp<any>(tabId, 'Accessibility.getFullAXTree', params, sessionId)
      .catch(() => ({ nodes: [] }));
    // Every page has a top document, so ask for it without waiting for the frames.
    const [all, metrics, page, topAx] = await Promise.all([
      this.frames(tabId), this.cdp<any>(tabId, 'Page.getLayoutMetrics'), this.pageState(tabId), readAx({}), capture(undefined),
    ]);
    const viewport = metrics.cssVisualViewport ?? metrics.visualViewport;
    const documents: SnapshotDocument[] = [];
    const frameDocs = await Promise.all(all.map(async (frame) => {
      const sessionId = frame.sessionId;
      const ax = frame === all[0] ? topAx : await readAx(frame.sessionRoot ? {} : { frameId: frame.frameId }, sessionId);
      const snap = await capture(sessionId);
      return { frame, ax, snap, sessionId };
    }));

    const ownerOf = new Map<string, { backendNodeId: number; sessionId: string }>();
    await Promise.all(all.filter((frame) => frame.parentId).map(async (frame) => {
      const parent = all.find((item) => item.frameId === frame.parentId);
      try {
        const owner = await this.cdp<{ backendNodeId: number }>(tabId, 'DOM.getFrameOwner', { frameId: frame.frameId }, parent?.sessionId);
        ownerOf.set(frame.frameId, { backendNodeId: owner.backendNodeId, sessionId: parent?.sessionId ?? '' });
      } catch { /* the frame is going away */ }
    }));

    for (const { frame, ax, snap, sessionId } of frameDocs) {
      const dom = new Map<number, DomInfo>();
      if (snap) {
        const strings: string[] = snap.strings;
        const docs: any[] = snap.documents;
        const docIndex = Math.max(0, docs.findIndex((doc, i) => (i === 0 && frame.sessionRoot) || strings[doc.frameId] === frame.frameId));
        const doc = docs[docIndex] ?? docs[0];
        if (doc) {
          const layout = new Map<number, number[]>();
          doc.layout.nodeIndex.forEach((nodeIndex: number, i: number) => layout.set(nodeIndex, doc.layout.bounds[i]));
          const overlays = new Set<number>();
          const nodes = doc.nodes;
          for (let i = 0; i < nodes.backendNodeId.length; i += 1) {
            const name = strings[nodes.nodeName[i]];
            const parent = nodes.parentIndex[i];
            if (name === 'BROWSER-PACT-OVERLAY' || overlays.has(parent)) overlays.add(i);
            const attrs: Record<string, string> = {};
            const pairs: number[] = nodes.attributes[i] ?? [];
            for (let k = 0; k < pairs.length; k += 2) attrs[strings[pairs[k]]] = strings[pairs[k + 1]];
            const bounds = layout.get(i);
            let inViewport = false;
            if (bounds) {
              const [bx, by, bw, bh] = bounds;
              const sx = doc.scrollOffsetX ?? 0;
              const sy = doc.scrollOffsetY ?? 0;
              const vw = frame.parentId ? Number.POSITIVE_INFINITY : viewport.clientWidth;
              const vh = frame.parentId ? Number.POSITIVE_INFINITY : viewport.clientHeight;
              inViewport = bx + bw > sx && bx < sx + vw && by + bh > sy && by < sy + vh;
            }
            dom.set(nodes.backendNodeId[i], { attributes: attrs, inViewport, overlay: overlays.has(i) });
          }
        }
      }
      const owner = ownerOf.get(frame.frameId);
      const parentDoc = owner ? { ...owner } : undefined;
      documents.push({
        sessionId: sessionId ?? '', frameId: frame.frameId, loaderId: frame.loaderId,
        nodes: ax.nodes ?? [],
        dom,
        ...(parentDoc ? { ownerBackendNodeId: parentDoc.backendNodeId, ownerSessionId: parentDoc.sessionId } : {}),
      });
    }
    // Content of an iframe is in view when the iframe is.
    const topDocs = documents;
    for (const doc of topDocs) {
      if (doc.ownerBackendNodeId === undefined) continue;
      const parent = topDocs.find((item) => (item.sessionId ?? '') === (doc.ownerSessionId ?? '') && item.dom?.has(doc.ownerBackendNodeId!));
      const inside = parent?.dom?.get(doc.ownerBackendNodeId)?.inViewport ?? true;
      for (const info of doc.dom?.values() ?? []) info.inViewport = inside;
    }

    if (rootHandle !== undefined && !/^@\d+$/.test(rootHandle)) {
      rootHandle = await this.rootRef(tabId, state, rootHandle);
    }
    const text = buildSnapshot({ url: page.url, title: page.title, documents }, {
      scope: options.scope, refs: state.refs, maxLines: options.maxLines, root: rootHandle,
    });
    return { text, page };
  }

  /** Turns a `root` selector into a ref by allocating one for the element. */
  private async rootRef(tabId: number, state: TabState, root: string): Promise<string> {
    let selector = root;
    if (root === 'main') {
      for (const query of ['main', '[role=main]']) {
        const found = await this.evaluate<boolean>(tabId, `(() => { const e = document.querySelector(${JSON.stringify(query)}); return !!e && e.getClientRects().length > 0; })()`);
        if (found) { selector = query; break; }
      }
      if (selector === 'main') selector = 'main, [role=main]';
    }
    const resolved = await this.resolve(tabId, selector, { force: true }).catch((error) => { throw error; });
    const handle = resolved.handle as ChromeHandle;
    const described = await this.cdp<any>(tabId, 'DOM.describeNode', { objectId: handle?.objectId }, handle?.sessionId);
    const backendNodeId = described.node.backendNodeId as number;
    return `@${state.refs.allocate(handle?.sessionId ?? '', backendNodeId, described.node.nodeName?.toLowerCase() ?? 'element', '')}`;
  }

  click(tabId: number, at: Point, { button, clickCount, humanlike, from, ...options }: ClickOptions) {
    const steps = stepsForClick(at, button, clickCount, humanlike, from);
    if (options.typing) steps[steps.length - 1].focus = { mark: true };
    return this.inputBatch(tabId, steps, this.inputOptions(options));
  }

  movePointer(tabId: number, at: Point, options: InputOptions, record = true) {
    return this.inputBatch(tabId, [{
      method: 'Input.dispatchMouseEvent', params: { type: 'mouseMoved', x: at.x, y: at.y, button: 'none', buttons: 0 },
    }], { ...this.inputOptions(options), record });
  }

  wheel(tabId: number, at: Point, dx: number, dy: number, options: InputOptions) {
    return this.inputBatch(tabId, [{
      method: 'Input.dispatchMouseEvent', params: { type: 'mouseWheel', x: at.x, y: at.y, deltaX: dx, deltaY: dy, button: 'none', buttons: 0 },
    }], this.inputOptions(options));
  }

  prepareTyping({ text, clear, slowly, submit, hasTarget }: TypeOptions) {
    const steps: InputStep[] = [];
    if (clear) {
      const select = chordSteps('ControlOrMeta+a', process.platform);
      select[0].focus = !hasTarget ? { mark: true } : { check: true };
      steps.push(...select, ...chordSteps('Backspace', process.platform));
    }
    const afterClear = steps.length;
    if (slowly) {
      for (const char of Array.from(text)) {
        const descriptor = keyDescriptor(char);
        if (!descriptor?.code && descriptor) {
          steps.push({ method: 'Input.insertText', params: { text: char } });
          continue;
        }
        if (!descriptor) { steps.push({ method: 'Input.insertText', params: { text: char } }); continue; }
        steps.push(
          { method: 'Input.dispatchKeyEvent', delayMs: 25, params: { type: 'keyDown', key: descriptor.key, code: descriptor.code, windowsVirtualKeyCode: descriptor.vk, text: descriptor.text ?? char } },
          { method: 'Input.dispatchKeyEvent', params: { type: 'keyUp', key: descriptor.key, code: descriptor.code, windowsVirtualKeyCode: descriptor.vk } },
        );
      }
    } else if (text) {
      steps.push({ method: 'Input.insertText', params: { text } });
    }
    if (!clear && steps.length && hasTarget) steps[0].focus = { check: true };
    if (submit) steps.push(...chordSteps('Enter', process.platform));
    if (clear && steps.length > afterClear) steps[afterClear].focus = { check: true };
    return (tabId: number, options: InputOptions) => {
      if (!steps.length) return Promise.resolve();
      return this.inputBatch(tabId, steps, { ...this.inputOptions(options), deadlineMs: inputDeadlineMs(steps.length, text.length) });
    };
  }

  prepareKeyPress(keys: string, repeat: number) {
    const steps: InputStep[] = [];
    for (let i = 0; i < repeat; i += 1) {
      try { steps.push(...chordSteps(keys, process.platform)); } catch (error) { fail('BAD_REQUEST', (error as Error).message); }
    }
    return (tabId: number, options: InputOptions) =>
      this.inputBatch(tabId, steps, { ...this.inputOptions(options), deadlineMs: inputDeadlineMs(steps.length) });
  }

  checkDragTargets(from: Resolved, to: Resolved) {
    if ((from.handle as ChromeHandle | undefined)?.sessionId || (to.handle as ChromeHandle | undefined)?.sessionId) {
      fail('ELEMENT_NOT_ACTIONABLE', 'Drag events cannot reach a cross-site iframe, so this drag was not started. Use browser_evaluate or click-based controls inside that frame.');
    }
  }

  async drag(tabId: number, from: Point, to: Point, options: InputOptions) {
    const { pointer, native } = buildDragPaths(from, to);
    const { kind } = await this.inputBatch(tabId, [...pointer, ...native], { ...this.inputOptions(options), deadlineMs: 15_000 });
    return kind;
  }

  private inputOptions({ documents, ...options }: InputOptions) {
    return { ...options, documents: documents as (ChromeDocument | undefined)[] | undefined };
  }

  /**
   * `documents`: where the targets were found. Chrome's queue can hold the input until another page has come.
   * What a pause cuts short goes on after Resume, in the extension. With `aimed`, input that a pause has held back
   * before more than pointer moves went out fails instead (`isInputPaused`), so that the caller can look at the page again.
   * `typing` joins a click on a field and the text for it.
   */
  async inputBatch(tabId: number, steps: InputStep[], { label, deadlineMs, record = true, documents = [], aimed = false, typing = randomUUID() }: {
    label?: string; deadlineMs?: number; record?: boolean; documents?: (InputDocument | undefined)[]; aimed?: boolean; typing?: string;
  } = {}) {
    const state = this.tab(tabId);
    const known = documents.filter((document, index) => document !== undefined
      && documents.findIndex((other) => other?.loaderId === document.loaderId) === index) as InputDocument[];
    const finished = Promise.withResolvers<void>();
    const call = this.broker.toolCall;
    // Nothing of this input goes out, and the error can hold the count of another one.
    if (call?.error) throw call.error;
    const chromeCall = call instanceof ToolCall ? call : undefined;
    const input = chromeCall?.input(steps, finished.promise);
    state.actedAt = performance.now();
    try {
      const result = await this.broker.request<{ dispatched: number; kind?: 'pointer' | 'html5' }>('input.batch', {
        tabId, steps, label, deadlineMs, typing, ...(known.length ? { documents: known } : {}), ...(aimed ? { aimed } : {}),
      }, (deadlineMs ?? 10_000) + 8_000);
      if (input) Object.assign(input, { dispatched: result.dispatched, dragged: true });
      if (record && result.dispatched > 0) this.recordingHooks?.recordInput(tabId, steps, label);
      return result;
    } catch (error) {
      if (input && isInputPaused(error)) chromeCall?.forget(input);
      else if (input && error instanceof ProtocolFailure) {
        Object.assign(input, { dispatched: error.data?.dispatched, dragged: error.data?.dragged === true });
      }
      throw this.unanswered(error);
    } finally {
      state.actedAt = performance.now();
      finished.resolve();
    }
  }

  async viewportCenter(tabId: number) {
    const metrics = await this.cdp<any>(tabId, 'Page.getLayoutMetrics');
    return { x: metrics.cssVisualViewport.clientWidth / 2, y: metrics.cssVisualViewport.clientHeight / 2 };
  }

  screenshot(tabId: number, options: ScreenshotOptions, timeoutMs?: number) {
    return this.broker.request<Screenshot>('screenshot', { tabId, ...options }, timeoutMs);
  }

  async answerDialog(tabId: number, accept: boolean, promptText?: string) {
    const state = this.tab(tabId);
    if (!state.dialog) fail('BAD_REQUEST', 'No JavaScript dialog is open on this tab.');
    const dialog = state.dialog;
    await this.cdp(tabId, 'Page.handleJavaScriptDialog', { accept, ...(promptText === undefined ? {} : { promptText }) });
    state.dialog = undefined;
    return { handled: dialog.type, accepted: accept };
  }

  setFiles(tabId: number, input: RemoteHandle, files: string[]) {
    const { objectId, sessionId } = input as ChromeHandle;
    if (this.broker.toolCall) this.broker.toolCall.changing = true;
    return this.cdp(tabId, 'DOM.setFileInputFiles', { files, objectId }, sessionId);
  }

  async uploadThroughChooser(tabId: number, files: string[], open: () => Promise<unknown>) {
    const chooserWait = new AbortController();
    const runSignal = this.broker.runContext?.signal;
    const signal = runSignal ? AbortSignal.any([runSignal, chooserWait.signal]) : chooserWait.signal;
    try {
      await this.cdp(tabId, 'Page.setInterceptFileChooserDialog', { enabled: true });
      const opened = this.waitForEvent(tabId, 'Page.fileChooserOpened', 8_000, signal);
      void opened.catch(() => undefined);
      await open();
      const chooser = await opened as { backendNodeId?: number; frameId?: string };
      if (chooser.backendNodeId === undefined) fail('CDP_ERROR', 'Chrome did not say which input opened the chooser.');
      const frame = (await this.frames(tabId)).find((item) => item.frameId === chooser.frameId);
      if (this.broker.toolCall) this.broker.toolCall.changing = true;
      await this.cdp(tabId, 'DOM.setFileInputFiles', { files, backendNodeId: chooser.backendNodeId }, frame?.sessionId);
    } finally {
      chooserWait.abort();
      await this.broker.outsideRun(() =>
        this.cdp(tabId, 'Page.setInterceptFileChooserDialog', { enabled: false }, undefined, 2_000)).catch(() => undefined);
    }
  }

  async downloads(spaceId: number) {
    return (await this.broker.request<{ downloads: Download[] }>('downloads.list', { spaceId })).downloads;
  }

  capabilities(tabId: number) {
    return this.broker.request('capabilities', { tabId });
  }

  async pageEnvironment(tabId: number) {
    const [page, version] = await Promise.all([
      this.evaluate<{ url: string; width: number; height: number; userAgent: string }>(tabId,
        '({url: location.href, width: innerWidth, height: innerHeight, userAgent: navigator.userAgent})'),
      this.cdp<{ product?: string }>(tabId, 'Browser.getVersion').catch(() => undefined),
    ]);
    const { broker } = this;
    return {
      page,
      // The report checks its connection and cancellation before reading the browser name.
      get browser() {
        const [product, release] = (version?.product ?? '').split('/');
        const browserName = broker.browser.name ?? product;
        const userAgentVersion = /\bEdg\/(\d+)/.exec(page.userAgent)?.[1]
          ?? /\b(?:Headless)?Chrome\/(\d+)/.exec(page.userAgent)?.[1];
        const major = release?.split('.')[0] || userAgentVersion;
        return `${browserName || 'Unknown browser'}${major ? ` ${major}` : ''}`;
      },
    };
  }

  onRequestFinished(listener: (tabId: number, requestId: string) => void) {
    this.requestFinishedListeners.add(listener);
  }

  private readBody<T>(tabId: number, request: NetRecord, method: string, { deadlineMs, timeoutMs }: BodyReadOptions) {
    return this.broker.request<T>('cdp', {
      tabId, method, params: { requestId: request.id }, sessionId: (request as ChromeRequest).sessionId, deadlineMs,
    }, timeoutMs);
  }

  responseBody(tabId: number, request: NetRecord, options?: BodyReadOptions) {
    return options ? this.readBody<ResponseBody>(tabId, request, 'Network.getResponseBody', options)
      : this.cdp<ResponseBody>(tabId, 'Network.getResponseBody', { requestId: request.id }, (request as ChromeRequest).sessionId);
  }

  requestBody(tabId: number, request: NetRecord, options: BodyReadOptions) {
    return this.readBody<RequestBody>(tabId, request, 'Network.getRequestPostData', options);
  }

  /** TIMEOUT tells the Agent that nothing reached the page, which nobody knows when no answer came. */
  private unanswered(error: unknown) {
    if (!(error instanceof ProtocolFailure) || error.code !== 'TIMEOUT' || !error.data?.noReply) return error;
    return new ProtocolFailure({
      code: 'INPUT_INTERRUPTED', message: `${error.message} The page can have got some of the input or all of it. Check the page before you retry.`, data: error.data,
    });
  }

  async sleep(ms: number, signal?: AbortSignal) {
    signal?.throwIfAborted();
    await sleep(ms);
  }

  /** Requests that have started and not finished, counted finished 150 ms after their response. */
  inFlight(state: TabState): number {
    const now = performance.now();
    let count = 0;
    for (const record of state.net.values()) {
      if (record.finishedAt !== undefined || record.failure !== undefined) continue;
      if (record.respondedAt !== undefined && now - record.respondedAt >= IN_FLIGHT_GRACE_MS) continue;
      if (/^(data|blob):/.test(record.url) || record.type === 'WebSocket' || record.type === 'EventSource') continue;
      count += 1;
    }
    return count;
  }

  /** Resolves with the next browser event, or after `ms`. */
  private nextEvent(ms: number) {
    return new Promise<void>((resolve) => {
      const done = () => { clearTimeout(timer); this.eventWaiters.delete(done); resolve(); };
      const timer = setTimeout(done, ms);
      this.eventWaiters.add(done);
    });
  }

  private async until(limitMs: number, done: () => boolean) {
    const deadline = performance.now() + limitMs;
    while (!done() && performance.now() < deadline) await this.nextEvent(25);
  }

  /** Waits until no request is in flight. */
  requestsDone(state: TabState, limitMs: number) {
    return this.until(limitMs, () => this.inFlight(state) === 0);
  }

  requestedSince(state: TabState, since: number) {
    return [...state.net.values()].some((record) => record.startedAt >= since);
  }

  /** When a tool last acted on the page, or its last request started, answered or ended. */
  lastActivity(state: TabState): number {
    let last = state.actedAt;
    for (const { startedAt, respondedAt = 0, finishedAt = 0 } of state.net.values()) last = Math.max(last, startedAt, respondedAt, finishedAt);
    return last;
  }

  requestSummary(state: TabState, since: number, until = Infinity) {
    return summarizeRequests([...state.net.values()].filter((record) => record.startedAt < until), { startedAt: since });
  }

  state(tabId: number) { return this.tab(tabId); }

  mask<T>(value: T): T { return maskCredentials(value as never) as T; }
}
