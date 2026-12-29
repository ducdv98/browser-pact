import { randomUUID } from 'node:crypto';
import { PAUSE_TIMEOUT_MS } from '../shared/executor.ts';
import { isInputPaused } from '../shared/input-deadline.ts';
import { ProtocolFailure } from '../shared/protocol-error.ts';
import type { AgentEvent, InputDocument, InputStep, SpaceSummary } from '../shared/protocol.ts';
import { ToolCall } from '../shared/tool-call.ts';
import type { BrokerClient } from './broker-client.ts';
import { fail } from './browser-driver.ts';
import type { TabState } from './browser-driver.ts';
import { isControlError } from './tool-call-context.ts';

/** Tools that wait for the page, which answers nothing while a JavaScript dialog is open. */
export const PAGE_TOOLS = new Set(['click', 'type', 'press', 'select', 'drag', 'hover', 'scroll', 'upload', 'snapshot', 'screenshot',
  'wait', 'evaluate', 'emulate', 'run'].map((name) => `browser_${name}`));
/** Tools that also end at once when their tab or Space goes away. The others learn that from their next request. */
const WATCHING_TOOLS = new Set(['click', 'type', 'press', 'select', 'drag', 'wait'].map((name) => `browser_${name}`));
/** Tools whose error says what the page has got. */
const INPUT_TOOLS = new Set(['click', 'type', 'press', 'select', 'drag', 'hover', 'scroll', 'upload'].map((name) => `browser_${name}`));

/** Refuses, once, a tool that the page cannot answer because of a dialog the Agent does not know of. */
export function refuseUntoldDialog(state: TabState, name: string) {
  if (!state.dialog || state.dialog.told || !PAGE_TOOLS.has(name)) return;
  state.dialog.told = true;
  const { type, message } = state.dialog;
  fail('ELEMENT_NOT_ACTIONABLE', `A JavaScript dialog (${type}) opened on the page: ${JSON.stringify(message)}. Nothing was done. Answer it with browser_dialog, then retry.`);
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A clock that stands still while the Agent is paused. */
export const agentTime = ({ pausedAt, pausedMs }: TabState & { pausedMs: number }) => (pausedAt ?? performance.now()) - pausedMs;

/** For waits that send no request: throws once the call has ended or the pause is too long. */
export function goOn(broker: BrokerClient, { pausedAt }: TabState) {
  const call = broker.toolCall;
  if (call?.error) throw call.error;
  if (pausedAt !== undefined && performance.now() - Math.max(pausedAt, call?.startedAt ?? 0) >= PAUSE_TIMEOUT_MS) {
    fail('AGENT_PAUSED_TIMEOUT', `The human paused the agent and did not resume within ${PAUSE_TIMEOUT_MS} ms.`);
  }
}

/** Waits for Resume. */
export async function resumed(broker: BrokerClient, state: TabState) {
  do {
    goOn(broker, state);
    await sleep(25);
  } while (state.pausedAt !== undefined);
  goOn(broker, state);
}

/** Notes what a change of the control state means for the pause of one tab. */
export function followPause(state: TabState & { pausedMs: number; control?: string }, control: string) {
  state.control = control;
  if (control === 'AGENT_PAUSED') {
    if (state.pausedAt === undefined) state.pauses += 1;
    state.pausedAt ??= performance.now();
  } else if (state.pausedAt !== undefined) {
    state.pausedMs += performance.now() - state.pausedAt;
    state.pausedAt = undefined;
  }
}

/** Watches the Space holding this tab, including control changes during a run with no pending browser request. */
export function watchControl(broker: BrokerClient, tabId: number, options: { spaceId?: number; allowPause: boolean }): { failed: Promise<never>; dispose: () => void } {
  const run = broker.runContext;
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
    broker.on('event', listener);
  });
  failed.catch(() => undefined);
  return { failed, dispose: () => { broker.off('event', listener); } };
}

/**
 * Runs a tool on the page of a tab. It ends at once when the Person takes over or stops the Agent, whatever it is
 * doing. A pause holds its requests back until Resume.
 */
export async function runOnPage<T>(broker: BrokerClient, name: string, tabId: number, run: () => Promise<T>): Promise<T> {
  // A script watches for itself and says where it stopped.
  if (name === 'browser_run' || !(PAGE_TOOLS.has(name) || name === 'browser_navigate')) return run();
  const call = new ToolCall();
  const watch = watchControl(broker, tabId, { allowPause: true });
  void watch.failed.catch((error: ProtocolFailure) => {
    if (isControlError(error) || WATCHING_TOOLS.has(name)) call.end(error);
  });
  try {
    return await Promise.race([broker.inCall(call, run), call.ended]);
  } catch (error) {
    if (isControlError(error)) call.end(error);
    const reason = call.error ?? error;
    throw INPUT_TOOLS.has(name) ? await call.told(reason) : reason;
  } finally {
    watch.dispose();
  }
}

export interface SendOptions {
  label?: string; deadlineMs?: number; documents?: (InputDocument | undefined)[]; aimed?: boolean; typing?: string;
}

/** TIMEOUT tells the Agent that nothing reached the page, which nobody knows when no answer came. */
function unanswered(error: unknown) {
  if (!(error instanceof ProtocolFailure) || error.code !== 'TIMEOUT' || !error.data?.noReply) return error;
  return new ProtocolFailure({
    code: 'INPUT_INTERRUPTED', message: `${error.message} The page can have got some of the input or all of it. Check the page before you retry.`, data: error.data,
  });
}

/**
 * Sends one batch of input and notes for the tool call what went out. What a pause cuts short goes on after Resume, in
 * the extension. With `aimed`, input that a pause has held back before more than pointer moves went out fails instead
 * (`isInputPaused`), so that the caller can look at the page again. `typing` joins a click on a field and the text for
 * it. `documents`: where the targets were found. The browser's queue can hold the input until another page has come.
 */
export async function sendInput(broker: BrokerClient, tabId: number, steps: InputStep[], {
  label, deadlineMs, documents = [], aimed = false, typing = randomUUID(),
}: SendOptions) {
  const known = documents.filter((document, index) => document !== undefined
    && documents.findIndex((other) => other?.loaderId === document.loaderId) === index) as InputDocument[];
  const finished = Promise.withResolvers<void>();
  const call = broker.toolCall;
  // Nothing of this input goes out, and the error can hold the count of another one.
  if (call?.error) throw call.error;
  const toolCall = call instanceof ToolCall ? call : undefined;
  const input = toolCall?.input(steps, finished.promise);
  try {
    const result = await broker.request<{ dispatched: number; kind?: 'pointer' | 'html5' }>('input.batch', {
      tabId, steps, label, deadlineMs, typing, ...(known.length ? { documents: known } : {}), ...(aimed ? { aimed } : {}),
    }, (deadlineMs ?? 10_000) + 8_000);
    if (input) Object.assign(input, { dispatched: result.dispatched, dragged: true });
    return result;
  } catch (error) {
    if (input && isInputPaused(error)) toolCall?.forget(input);
    else if (input && error instanceof ProtocolFailure) {
      Object.assign(input, { dispatched: error.data?.dispatched, dragged: error.data?.dragged === true });
    }
    throw unanswered(error);
  } finally {
    finished.resolve();
  }
}
