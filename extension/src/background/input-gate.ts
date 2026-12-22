import { createInputDeadline, inputOutcome, permitHasTime, PERMIT_ASK_TOTAL_MS, PERMIT_LIFETIME_MS, PERMIT_REASK_MS } from '../../../shared/input-deadline.ts';
import type { InputProgress } from '../../../shared/input-deadline.ts';
import { ProtocolFailure } from '../../../shared/protocol-error.ts';
import type { ErrorCode, InputStep, JsonObject, OperationArgs } from '../../../shared/protocol.ts';
import type { Box, HitResult, Permit, PermitReport } from '../overlay-messages.ts';
import type { DebuggerSessions } from './debugger-sessions.ts';
import { failure } from './failure.ts';
import { toFramePoint } from './frame-input-routing.ts';
import type { OverlayChannel } from './overlay-channel.ts';
import { interruptible } from './space-queue.ts';
import type { Agent, SpaceRegistry, SpaceTab } from './spaces.ts';
import { focusClient } from './focus-client.ts';

interface Point { x: number; y: number }
interface Destination { frameId: number; point: Point; chain: Box[]; interactive: boolean; path: number[] }

const MAX_FRAME_DEPTH = 10;
const DRAG_MARK = 'application/x-browser-pact-drag';

function code(error: unknown): ErrorCode | undefined {
  return error && typeof error === 'object' && 'code' in error ? (error as { code: ErrorCode }).code : undefined;
}

function isPoint(step: InputStep): step is InputStep & { params: { x: number; y: number } } {
  return typeof step.params.x === 'number' && typeof step.params.y === 'number';
}

function printable(step: InputStep) {
  const { key, modifiers = 0 } = step.params as { key?: string; modifiers?: number };
  return step.method === 'Input.dispatchKeyEvent' && typeof key === 'string' && Array.from(key).length === 1
    && (modifiers & ~8) === 0 && (step.params.type === 'keyDown' || step.params.type === 'rawKeyDown');
}

/** Whether a step that the page never got can go again. Chrome has already moved its pointer or button for a mouse step. */
const canSendAgain = ({ method }: InputStep) => method === 'Input.dispatchKeyEvent' || method === 'Input.insertText';

export class InputGate {
  private readonly registry: SpaceRegistry;
  private readonly sessions: DebuggerSessions;
  private readonly channel: OverlayChannel;
  /** The last burst of each tab. It is done only after its cleanup, which outlives an action that was ended. */
  private readonly bursts = new Map<number, Promise<unknown>>();

  constructor(registry: SpaceRegistry, sessions: DebuggerSessions, channel: OverlayChannel) {
    this.registry = registry;
    this.sessions = sessions;
    this.channel = channel;
  }

  /** Runs one burst. The Space's queue goes on as soon as an action is ended, so wait for the cleanup of the last one. */
  async batch(agent: Agent, tab: SpaceTab, args: OperationArgs['input.batch'], signal: AbortSignal) {
    const previous = this.bursts.get(tab.tabId) ?? Promise.resolve();
    const burst = interruptible(previous, signal).then(() => this.burst(agent, tab, args, signal));
    const done = Promise.allSettled([previous, burst]);
    this.bursts.set(tab.tabId, done);
    void done.then(() => { if (this.bursts.get(tab.tabId) === done) this.bursts.delete(tab.tabId); });
    return burst;
  }

  private async burst(agent: Agent, tab: SpaceTab, args: OperationArgs['input.batch'], signal: AbortSignal) {
    const { tabId } = tab;
    const { space } = tab;
    const steps = args.steps;
    const deadline = createInputDeadline(args.deadlineMs ?? 10_000);
    const timer = setTimeout(() => deadline.expire(), deadline.remainingMs());
    const progress: InputProgress = { dispatched: 0, confirmed: 0, total: steps.length };
    const touched = new Set<number>();
    const inert = new Set<number>();
    const state: { pressed?: { frameId: number; chain: Box[]; path: number[] }; dragData?: JsonObject; kind: 'pointer' | 'html5'; dropped?: boolean; last?: Point } = { kind: 'pointer' };
    const secret = crypto.randomUUID();
    const dragging = steps.some((step) => step.drag);
    let dialogOpen = false;
    const dialogOpened = Promise.withResolvers<void>();
    const onDebugger = (source: chrome.debugger.DebuggerSession, method: string, params?: object) => {
      if (source.tabId !== tabId) return;
      if (method === 'Input.dragIntercepted') state.dragData = (params as { data: JsonObject }).data;
      // A JavaScript dialog freezes its page, so a step that opens one cannot finish until the dialog is answered.
      if (method === 'Page.javascriptDialogOpening' && !source.sessionId) { dialogOpen = true; dialogOpened.resolve(); }
    };
    chrome.debugger.onEvent.addListener(onDebugger);
    const results: JsonObject[] = [];
    let nativeOpen = false;
    let sendingAgain = false;
    let failureError: unknown;
    let gateClosed = false;
    let navigated = false;
    const onCommitted = (details: chrome.webNavigation.WebNavigationFramedCallbackDetails) => {
      if (details.tabId === tabId && details.frameId === 0) navigated = true;
    };
    chrome.webNavigation.onCommitted.addListener(onCommitted);

    const command = (method: string, params: JsonObject, sessionId?: string) =>
      this.sessions.gate(tab, method, params, signal, sessionId);
    // Cleanup also runs after Take over, which has ended the action's own signal and its debugger.
    const undo = (method: string, params: JsonObject, own: AbortSignal) => this.sessions.undoGate(tab, method, params, own);
    // An unanswered request is asked again every 400 ms, for about 3 s and never past the deadline.
    const ask = async <T>(frameId: number, message: Parameters<OverlayChannel['request']>[2], timeout = PERMIT_REASK_MS): Promise<T> => {
      const started = performance.now();
      for (;;) {
        try {
          return await this.channel.request<T>(tabId, frameId, message, timeout, signal);
        } catch (error) {
          if (code(error) !== 'TIMEOUT') throw error;
          signal.throwIfAborted();
          if (performance.now() - started + timeout > PERMIT_ASK_TOTAL_MS || deadline.remainingMs() <= 0) throw error;
        }
      }
    };

    const requireControl = () => {
      signal.throwIfAborted();
      const decision = this.registry.decision(space, agent);
      if (decision.kind === 'reject') throw failure(decision.code, decision.message);
      if (decision.kind === 'wait') throw failure('USER_IN_CONTROL', 'The Person paused the agent.');
      if (navigated) throw failure('PAGE_NAVIGATED', 'The page navigated during the input.');
    };

    const arm = async (frameId: number) => {
      if (inert.has(frameId)) return;
      const paint = this.channel.frameIds(tabId).length > 1;
      await ask(frameId, { type: 'gate-arm', inert: true, paint }, PERMIT_REASK_MS + (paint ? 500 : 0));
      inert.add(frameId);
      touched.add(frameId);
    };

    const destinationFor = async (step: InputStep): Promise<Destination> => {
      const started = performance.now();
      const keyboard = !isPoint(step) || step.method === 'Input.dispatchKeyEvent' || step.method === 'Input.insertText';
      for (;;) {
        requireControl();
        try {
          return await this.route(tab, step, keyboard, state, ask, signal);
        } catch (error) {
          const elapsed = performance.now() - started;
          if (code(error) !== 'TIMEOUT' || elapsed > PERMIT_ASK_TOTAL_MS || deadline.remainingMs() < PERMIT_REASK_MS) throw error;
        }
      }
    };

    // A frozen page (an open JavaScript dialog) cannot answer; its queued commands run once it is answered.
    const bounded = (promise: Promise<unknown>, ms = 1_500) => Promise.race([
      promise.catch(() => undefined), new Promise((resolve) => setTimeout(resolve, ms)),
    ]);
    const closeNative = async () => {
      if (!nativeOpen) return;
      nativeOpen = false;
      await bounded(undo('Input.setIgnoreInputEvents', { ignore: true }, AbortSignal.timeout(2_000)), dialogOpen ? 100 : 2_000);
    };

    try {
      // Set first: Chrome can still carry out a command whose answer the action did not wait for.
      gateClosed = true;
      await command('Input.setIgnoreInputEvents', { ignore: true });
      if (dragging) await command('Input.setInterceptDrags', { enabled: true });
      await arm(0);
      requireControl();
      if (!deadline.expired) {
        if (args.label !== undefined && space.summary.statusText !== args.label) {
          space.summary.statusText = args.label;
          this.registry.changed(space);
        }
        this.channel.post(tabId, 0, { type: 'action-label', label: args.label });
      }
      for (let index = 0; index < steps.length; index += 1) {
        let step = steps[index];
        requireControl();
        if (deadline.expired) break;
        if (step.drag === 'native' || (step.drag === 'pointer' && state.dragData)) {
          // A native drag replaces the remaining pointer steps; native steps need an intercepted drag.
          const wanted = step.drag === 'native';
          if (wanted === !!state.dragData) {
            if (wanted) {
              state.kind = 'html5';
              step = { ...step, params: { ...step.params, data: this.withMark(state.dragData!, secret) } };
            }
          } else { progress.total -= 1; continue; }
        }
        if (step.delayMs) await interruptible(new Promise((resolve) => setTimeout(resolve, Math.min(step.delayMs!, Math.max(0, deadline.remainingMs())))), signal);
        if (deadline.expired) break;
        const destination = await destinationFor(step);
        // Frames between the top document and the destination must not cover it; only the destination gets a permit.
        for (const frameId of destination.path) await arm(frameId);
        if (step.focus?.check) {
          const check = await ask<{ ok: boolean; description: string }>(destination.frameId, { type: 'gate-check' });
          if (!check.ok) {
            throw failure('ELEMENT_NOT_ACTIONABLE',
              `Focus moved to ${check.description} before typing${progress.dispatched ? ' (the field was already cleared)' : ''}. Nothing was typed by this step; check the page and retry.`);
          }
        }
        const judged = (step.method === 'Input.dispatchMouseEvent' && step.params.type === 'mousePressed') || printable(step);
        if (judged && this.channel.frameIds(tabId).length > 1) {
          await Promise.all(this.channel.frameIds(tabId).map((id) => ask(id, { type: 'gate-reset' }).catch(() => undefined)));
        }
        const permit = step.drag === 'native' ? { ...this.permitFor(step, destination.point), kind: 'drag' as const, secret } : this.permitFor(step, destination.point);
        const installedAt = performance.now();
        await ask(destination.frameId, { type: 'gate-permit', permit });
        let report: PermitReport | undefined;
        try {
          if (deadline.expired) break;
          if (!permitHasTime(installedAt + permit.lifetimeMs, performance.now())) {
            throw failure('TIMEOUT', 'The input permit expired before the step was sent.');
          }
          requireControl();
          nativeOpen = true;
          try {
            await command('Input.setIgnoreInputEvents', { ignore: false });
            requireControl();
            if (deadline.expired) break;
            if (!permitHasTime(installedAt + permit.lifetimeMs, performance.now())) {
              throw failure('TIMEOUT', 'The input permit expired before the step was sent.');
            }
            if (!sendingAgain) progress.dispatched += 1;
            sendingAgain = false;
            if (step.method === 'Input.dispatchMouseEvent' && step.params.type === 'mousePressed') await focusClient.activateBeforePress(space.windowId);
            const sent = command(step.method, step.params, step.sessionId);
            await Promise.race([sent, dialogOpened.promise]);
            // Chrome passes a wheel on, from an iframe with no room to the page around it, only after it has answered.
            // Closing the gate before that drops the scroll, so wait until each document it can reach has drawn.
            if (step.params.type === 'mouseWheel' && !dialogOpen) {
              // The scroll needs only the native gate. Without a permit the page takes no wheel from the Person.
              // The frame handles its messages in order, so its answer below comes after this one.
              void this.channel.request(tabId, destination.frameId, { type: 'gate-revoke' }, 900, signal).catch(() => undefined);
              for (const frameId of [...destination.path].reverse()) {
                if (dialogOpen || navigated || signal.aborted) break;
                await Promise.race([dialogOpened.promise, this.channel.request(tabId, frameId, { type: 'gate-arm', inert: true, paint: true }, 900, signal).catch(() => undefined)]);
              }
            }
          } finally {
            await closeNative();
          }
          if (step.method === 'Input.dispatchMouseEvent' && isPoint(step) && typeof step.params.type === 'string'
            && !signal.aborted && !navigated && this.registry.decision(space, agent).kind === 'run') {
            this.channel.post(tabId, 0, { type: 'cursor', x: step.params.x, y: step.params.y, eventType: step.params.type });
          }
        } finally {
          // The page of an open dialog cannot answer; its permit lapses on its own.
          if (!dialogOpen) report = await ask<PermitReport>(destination.frameId, { type: 'gate-revoke' }).catch(() => undefined);
        }
        if (dialogOpen) {
          // What the step started is as far as the input goes; the rest waits for the dialog to be answered.
          progress.total = progress.dispatched;
          progress.confirmed = progress.dispatched;
          break;
        }
        if (report?.refusedLate && canSendAgain(step)) {
          // The page never got it, so it is safe to send again under a new permit, until the deadline.
          sendingAgain = true;
          index -= 1;
          continue;
        }
        if (step.drag === 'native' && step.params.type === 'drop') {
          state.dropped = true;
          // The drag started with a held button; release it where the drop happened.
          await command('Input.setIgnoreInputEvents', { ignore: false });
          nativeOpen = true;
          try {
            await command('Input.dispatchMouseEvent', { type: 'mouseReleased', x: Number(step.params.x), y: Number(step.params.y), button: 'left', buttons: 0, clickCount: 1 });
          } finally { await closeNative(); }
        }
        if (step.method === 'Input.dispatchMouseEvent' && step.params.type === 'mousePressed') {
          state.pressed = { frameId: destination.frameId, chain: destination.chain, path: destination.path };
        } else if (step.method === 'Input.dispatchMouseEvent' && step.params.type === 'mouseReleased') {
          state.pressed = undefined;
        }
        if (step.method === 'Input.dispatchMouseEvent') state.last = { x: Number(step.params.x), y: Number(step.params.y) };
        if (report && (!step.drag || report.refusedLate)) await this.judge(tab, step, destination, report, progress, ask, command);
        if (step.drag === 'pointer') await new Promise((resolve) => setTimeout(resolve, 15));
        if (step.focus?.mark) await ask(destination.frameId, { type: 'gate-mark' }).catch(() => undefined);
        progress.confirmed += 1;
        results.push({});
      }
      if (dragging && !state.dropped && state.dragData) {
        // A drag the page started late, or one that never reached its drop, is cancelled.
        throw failure('ELEMENT_NOT_ACTIONABLE', 'The page started a drag that could not be dropped there.');
      }
    } catch (error) {
      failureError = error;
    } finally {
      clearTimeout(timer);
      chrome.webNavigation.onCommitted.removeListener(onCommitted);
      chrome.debugger.onEvent.removeListener(onDebugger);
      if (dragging && state.dragData && !state.dropped && state.last) {
        const cancel = AbortSignal.timeout(2_000);
        await undo('Input.setIgnoreInputEvents', { ignore: false }, cancel).catch(() => undefined);
        await undo('Input.dispatchDragEvent', { type: 'dragCancel', x: state.last.x, y: state.last.y, data: state.dragData }, cancel).catch(() => undefined);
        await undo('Input.dispatchMouseEvent', { type: 'mouseReleased', x: state.last.x, y: state.last.y, button: 'left', buttons: 0, clickCount: 1 }, cancel).catch(() => undefined);
        await undo('Input.setIgnoreInputEvents', { ignore: true }, cancel).catch(() => undefined);
      }
      if (dragging) await bounded(undo('Input.setInterceptDrags', { enabled: false }, AbortSignal.timeout(2_000)), dialogOpen ? 100 : 2_000);
      await closeNative();
      // Restore the shield in every document that was opened, then reopen native input.
      const restore = AbortSignal.timeout(3_000);
      if (dialogOpen) {
        for (const frameId of touched) this.channel.post(tabId, frameId, { type: 'gate-arm', id: 0, inert: false });
      } else {
        await Promise.all([...touched].map((frameId) =>
          this.channel.request(tabId, frameId, { type: 'gate-arm', inert: false }, 1_000, restore).catch(() => undefined)));
      }
      if (gateClosed) await bounded(undo('Input.setIgnoreInputEvents', { ignore: false }, restore), dialogOpen ? 100 : 3_000);
    }

    progress.expired = deadline.expired;
    if (failureError !== undefined) {
      const reason = failureError instanceof ProtocolFailure ? failureError : undefined;
      const errCode = code(failureError);
      if (!errCode) throw failureError;
      const message = failureError instanceof Error ? failureError.message : 'The input failed.';
      if (reason?.data?.dispatched !== undefined) throw failureError;
      const outcome = inputOutcome({ ...progress, error: { code: errCode, message } });
      if (!outcome.ok) throw new ProtocolFailure(outcome.error);
    }
    const outcome = inputOutcome(progress);
    if (!outcome.ok) throw new ProtocolFailure(outcome.error);
    return { dispatched: progress.dispatched, kind: state.kind };
  }

  private withMark(data: JsonObject, secret: string): JsonObject {
    const items = Array.isArray(data.items) ? data.items : [];
    return { ...data, items: [...items, { mimeType: DRAG_MARK, data: secret }] };
  }

  private permitFor(step: InputStep, point: Point): Permit {
    const base = { lifetimeMs: PERMIT_LIFETIME_MS, x: point.x, y: point.y };
    const { params } = step;
    switch (step.method) {
      case 'Input.dispatchMouseEvent':
        if (params.type === 'mouseWheel') return { ...base, kind: 'wheel' };
        return {
          ...base, kind: 'mouse',
          press: params.type === 'mousePressed' ? 'down' : params.type === 'mouseReleased' ? 'up' : 'move',
        };
      case 'Input.dispatchKeyEvent': return { lifetimeMs: PERMIT_LIFETIME_MS, kind: 'key', key: typeof params.key === 'string' ? params.key : undefined };
      case 'Input.insertText':
      case 'Input.imeSetComposition': return { lifetimeMs: PERMIT_LIFETIME_MS, kind: 'text' };
      case 'Input.dispatchTouchEvent': return { ...base, kind: 'touch' };
      case 'Input.synthesizeScrollGesture': return { ...base, kind: params.gestureSourceType === 'touch' ? 'touch' : 'wheel' };
      default: return { ...base, kind: 'mouse', press: 'move' };
    }
  }

  private async route(
    tab: SpaceTab, step: InputStep, keyboard: boolean,
    state: { pressed?: { frameId: number; chain: Box[]; path: number[] } },
    ask: <T>(frameId: number, message: Parameters<OverlayChannel['request']>[2], timeout?: number) => Promise<T>,
    signal: AbortSignal,
  ): Promise<Destination> {
    const { tabId } = tab;
    let frameId = 0;
    const chain: Box[] = [];
    const path: number[] = [0];
    if (keyboard) {
      for (let depth = 0; depth < MAX_FRAME_DEPTH; depth += 1) {
        const result = await ask<HitResult>(frameId, { type: 'gate-focus' });
        if (result.kind !== 'frame') return { frameId, point: { x: 0, y: 0 }, chain, interactive: result.kind === 'page' ? result.interactive : true, path };
        const next = await this.channel.claim(tabId, result.nonce, 400, signal);
        if (next === undefined) throw failure('TIMEOUT', 'The focused frame did not answer.');
        frameId = next;
        path.push(frameId);
      }
      return { frameId, point: { x: 0, y: 0 }, chain, interactive: true, path };
    }
    let point: Point = { x: Number(step.params.x), y: Number(step.params.y) };
    const held = step.method === 'Input.dispatchMouseEvent'
      && (step.params.type === 'mouseReleased' || (step.params.type === 'mouseMoved' && Number(step.params.buttons ?? 0) > 0));
    if (held && state.pressed) {
      for (const box of state.pressed.chain) {
        const local = toFramePoint(point, box, true);
        if (!local) break;
        point = local;
      }
      return { frameId: state.pressed.frameId, point, chain: state.pressed.chain, interactive: true, path: state.pressed.path };
    }
    for (let depth = 0; depth < MAX_FRAME_DEPTH; depth += 1) {
      const result = await ask<HitResult>(frameId, { type: 'gate-hit', x: point.x, y: point.y });
      if (result.kind !== 'frame') return { frameId, point, chain, interactive: result.kind === 'page' ? result.interactive : true, path };
      const next = await this.channel.claim(tab.tabId, result.nonce, 400, signal);
      if (next === undefined) throw failure('TIMEOUT', 'The frame under the pointer did not answer.');
      const local = toFramePoint(point, result.box);
      if (!local) return { frameId, point, chain, interactive: false, path };
      chain.push(result.box);
      point = local;
      frameId = next;
      path.push(frameId);
    }
    return { frameId, point, chain, interactive: true, path };
  }

  private async judge(
    tab: SpaceTab, step: InputStep, destination: Destination, report: PermitReport, progress: InputProgress,
    ask: <T>(frameId: number, message: Parameters<OverlayChannel['request']>[2], timeout?: number) => Promise<T>,
    command: (method: string, params: JsonObject, sessionId?: string, signal?: AbortSignal) => Promise<unknown>,
  ) {
    const press = step.method === 'Input.dispatchMouseEvent' && step.params.type === 'mousePressed';
    const releaseButton = async () => {
      await command('Input.setIgnoreInputEvents', { ignore: false }).catch(() => undefined);
      await command('Input.dispatchMouseEvent', { ...step.params, type: 'mouseReleased', buttons: 0 }).catch(() => undefined);
      await command('Input.setIgnoreInputEvents', { ignore: true }).catch(() => undefined);
    };
    if (report.refusedLate) {
      if (press || Number(step.params.buttons ?? 0) > 0) await releaseButton();
      throw new ProtocolFailure({
        code: 'INPUT_INTERRUPTED',
        message: `The page was too busy to take the last input in time, so it did not get it. ${progress.dispatched} of ${progress.total} input step(s) were dispatched. Check the page before you retry.`,
        data: { dispatched: progress.dispatched },
      });
    }
    if ((press || printable(step)) && report.saw === 0 && destination.interactive && !report.lateOverlay) {
      const others = await Promise.all(this.channel.frameIds(tab.tabId).map((frameId) =>
        ask<{ seenSinceArm: number; lateOverlay: boolean }>(frameId, { type: 'gate-seen' }).catch(() => undefined)));
      const anySeen = others.some((entry) => !entry || entry.seenSinceArm > 0 || entry.lateOverlay);
      if (!anySeen) {
        if (press) await releaseButton();
        throw new ProtocolFailure({
          code: 'INPUT_BLOCKED',
          message: progress.dispatched > 1
            ? 'Chrome dropped the input: a Chrome dialog is probably open on this tab. Some earlier input of this action went out; check the page before retrying, and hand off so the Person can close the dialog.'
            : 'Chrome dropped the input: a Chrome dialog is probably open on this tab. Hand off so the Person can close it, then retry.',
          data: { dispatched: progress.dispatched },
        });
      }
    }
    const release = step.method === 'Input.dispatchMouseEvent' && step.params.type === 'mouseReleased'
      && step.params.button === 'left' && !step.drag && report.pressTarget !== undefined;
    if (release && !report.clicked) {
      const same = report.pressTarget === report.releaseTarget;
      const detail = same && report.humanButtons === 0
        ? 'no click event reached the page'
        : 'the click could not be confirmed';
      throw new ProtocolFailure({
        code: 'INPUT_INTERRUPTED',
        message: `The page got the press and release, but ${detail}. A Person's mouse input may have interfered. Check the page before retrying (${progress.dispatched} step(s) dispatched).`,
        data: { dispatched: progress.dispatched },
      });
    }
  }
}
