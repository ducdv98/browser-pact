import { debuggerApi } from '#extension-platform';
import { askTimeoutMs, createInputDeadline, inputOutcome, inputPaused, isInputPaused, permitHasTime, PERMIT_ASK_TOTAL_MS, PERMIT_LIFETIME_MS, PERMIT_REASK_MS } from '../../../shared/input-deadline.ts';
import type { InputDeadline, InputProgress } from '../../../shared/input-deadline.ts';
import { inputBlockedMessage } from '../../../shared/input-blocked.ts';
import { ProtocolFailure } from '../../../shared/protocol-error.ts';
import type { InputStep, JsonObject, OperationArgs } from '../../../shared/protocol.ts';
import type { Box, HitResult, Permit, PermitReport } from '../overlay-messages.ts';
import type { DebuggerSessions } from './debugger-sessions.ts';
import { errorCode, failure } from './failure.ts';
import { routeInputDocument, toFramePoint } from './frame-input-routing.ts';
import type { Frame, OverlayChannel } from './overlay-channel.ts';
import { interruptible } from './space-queue.ts';
import type { Agent, SpaceRegistry, SpaceTab } from './spaces.ts';
import { focusClient, takesFocus } from './focus-client.ts';
import { createNativeGate } from './native-gate.ts';

interface Point { x: number; y: number }
interface Destination {
  frame: Frame;
  /** In the frame's own coordinates. Touch steps have one for each finger; key steps have none. */
  points: Point[];
  chain: Box[];
  interactive: boolean;
  path: Frame[];
  /** The page around it cannot reach into one of the frames on the way, so another process may draw it. */
  crossOrigin?: boolean;
  /**
   * The document under the pointer while a button that went down elsewhere is held. Chrome sends such input to the
   * one or the other: a frame of another process keeps it only for a selection, a scrollbar or the like.
   */
  under?: Destination;
}
type HeldDestination = Pick<Destination, 'frame' | 'chain' | 'path'>;
/** What Chrome keeps between steps: input goes to the document where the button or the first finger went down. */
interface Held {
  /** The last point of the pointer in the viewport. */
  last?: Point;
  pressed?: HeldDestination & { button: string };
  touch?: HeldDestination & { points: Point[] };
}
type Ask = <T>(frame: Frame, message: Parameters<OverlayChannel['request']>[2], timeout?: number) => Promise<T>;
type Command = <T = unknown>(method: string, params: JsonObject, sessionId?: string, sending?: () => void) => Promise<T>;

/** Requests about a step that has gone out. The deadline ends no such request. */
const AFTER_STEP = new Set(['gate-revoke', 'gate-seen', 'gate-mark']);
const BUTTONS: Record<string, number> = { left: 0, middle: 1, right: 2, back: 3, forward: 4 };

const MAX_FRAME_DEPTH = 10;
/** How long an action waits, in all, for the Person's mouse on the Dock. */
const DOCK_HOLD_MS = 1_000;
/** A mouse that has not moved for this long has come to rest. */
const MOUSE_REST_MS = 100;
/** On a page with cross-site frames, how long after a gap the next one can come. */
const PAINTED_GAP_MS = 100;
/** A moving mouse sends at least one event in this time. */
const MOUSE_EVENT_MS = 16;
/** A gap follows a moving mouse until it has been still for this long: a hand halts on its way, and a busy page reports late. */
const FOLLOW_REST_MS = 200;
/** How long the gaps of one action stay open, in all, for a mouse that moves. */
const MOUSE_FOLLOW_MS = 1_000;
const DRAG_MARK = 'application/x-browser-pact-drag';

function isPoint({ x, y }: JsonObject): boolean {
  return Number.isFinite(x) && Number.isFinite(y);
}

const toPoint = ({ x, y }: JsonObject): Point => ({ x: Number(x), y: Number(y) });

/** Where a step goes in the page. A touch step has a point for each finger, and none when the last one lifts. */
function pointsOf({ method, params }: InputStep): Point[] {
  const points = method === 'Input.dispatchTouchEvent' ? params.touchPoints : [params];
  return Array.isArray(points) ? (points as JsonObject[]).filter(isPoint).map(toPoint) : [];
}

const isPointerInput = ({ method }: InputStep) => !['Input.dispatchKeyEvent', 'Input.insertText', 'Input.imeSetComposition'].includes(method);
const isPress = ({ method, params }: InputStep) => method === 'Input.dispatchMouseEvent' && params.type === 'mousePressed';
const isRelease = ({ method, params }: InputStep) => method === 'Input.dispatchMouseEvent' && params.type === 'mouseReleased';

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
  /** What a burst left held. Raw commands press, move and release in bursts of their own. */
  private readonly held = new WeakMap<SpaceTab, Held & { attachment?: object }>();

  /**
   * The document whose overlay has noted the element that a text is meant for, and the action of that text. Another
   * action can come between a click on a field and its text. There is no document if the overlay did not answer.
   */
  private readonly typingFocus = new WeakMap<SpaceTab, { typing?: string; document?: Frame['document'] }>();

  constructor(registry: SpaceRegistry, sessions: DebuggerSessions, channel: OverlayChannel) {
    this.registry = registry;
    this.sessions = sessions;
    this.channel = channel;
  }

  /** The native command and the top document's shield must both answer before input can run. */
  async probe(tab: SpaceTab, signal: AbortSignal) {
    // The Space queue holds new bursts, but an interrupted burst may still be restoring the native gate.
    await interruptible(this.bursts.get(tab.tabId) ?? Promise.resolve(), signal);
    const { tabId } = tab;
    const { document } = this.channel.frame(tabId, 0);
    const answers = (probe: Promise<unknown>) => probe.then(() => true, () => {
      signal.throwIfAborted();
      return false;
    });
    const [input, shield] = await Promise.all([
      // The native gate is already open between bursts. Check support without closing it or sending input.
      answers(this.sessions.gate(tab, 'Input.setIgnoreInputEvents', { ignore: false }, signal)),
      document ? answers(this.channel.request(tabId, 0, { type: 'gate-focus' }, PERMIT_REASK_MS, signal, document)) : false,
    ]);
    return { input, inputGate: input && shield && this.channel.frame(tabId, 0).document === document };
  }

  /** Runs one burst. The Space's queue goes on as soon as an action is ended, so wait for the cleanup of the last one. */
  async batch(agent: Agent, tab: SpaceTab, args: OperationArgs['input.batch'], signal: AbortSignal, progress: InputProgress) {
    const previous = this.bursts.get(tab.tabId) ?? Promise.resolve();
    const burst = interruptible(previous, signal).then(() => this.burst(agent, tab, args, signal, progress));
    const done = Promise.allSettled([previous, burst]);
    this.bursts.set(tab.tabId, done);
    void done.then(() => { if (this.bursts.get(tab.tabId) === done) this.bursts.delete(tab.tabId); });
    return burst;
  }

  private async burst(agent: Agent, tab: SpaceTab, args: OperationArgs['input.batch'], signal: AbortSignal, progress: InputProgress) {
    const { tabId } = tab;
    const { space } = tab;
    const steps = args.steps;
    const deadline = createInputDeadline(args.deadlineMs ?? 10_000);
    const timer = setTimeout(() => deadline.expire(), deadline.remainingMs());
    /** Every document that was asked to make its shield inert, also if it has not answered. */
    const touched = new Map<Frame['document'], Frame>();
    const inert = new Set<Frame['document']>();
    const state: Held & { dragData?: JsonObject; kind: 'pointer' | 'html5'; dropped?: boolean; typedIn: Map<number, Frame['document']> } = { kind: 'pointer', typedIn: new Map() };
    let attachment: object | undefined;
    const secret = crypto.randomUUID();
    const dragging = steps.some((step) => step.drag);
    /**
     * Whether the blocker of the top document is up, which keeps the Person's mouse off the page and all its frames.
     * Undefined while the document has not answered.
     */
    let covered: boolean | undefined = true;
    let coveredAt = -Infinity;
    /** Chrome does not draw the page, so nobody can tell when a blocker there counts. */
    let unpainted = false;
    let dialogOpen = false;
    const dialogOpened = Promise.withResolvers<void>();
    const onDebugger = (source: chrome.debugger.DebuggerSession, method: string, params?: object) => {
      if (source.tabId !== tabId) return;
      if (method === 'Input.dragIntercepted') {
        state.dragData = (params as { data: JsonObject }).data;
        ignoreFailure(native.want('gap', false));
        ignoreFailure(native.want('dock', false));
      }
      // A JavaScript dialog freezes its page, so a step that opens one cannot finish until the dialog is answered.
      if (method === 'Page.javascriptDialogOpening' && !source.sessionId) { dialogOpen = true; dialogOpened.resolve(); }
    };
    debuggerApi().onEvent.addListener(onDebugger);
    /** Chrome or the page can forget a button or key that is held through a pause, so what has begun ends first. */
    const keysHeld = new Map<unknown, Frame>();
    const { confirmed: confirmedBefore } = progress;
    let pressing = false;
    let next = 0;
    const results: JsonObject[] = [];
    let sendingAgain = false;
    let failureError: unknown;
    let gateClosed = false;
    let navigated = false;
    /** Frames with a new document, which has no Shield until it hears from the worker. */
    const unshielded = new Set<number>();
    let ended = false;
    const awaitShield = async (frameId: number) => {
      unshielded.add(frameId);
      ignoreFailure(native.want('gap', false));
      while (!ended && !signal.aborted) {
        // The worker sends a new overlay its state first, so one that answers has its Shield up.
        const answered = await this.channel.request(tabId, frameId, { type: 'gate-seen' }, 500).then(() => true, () => false);
        if (answered) { unshielded.delete(frameId); return; }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };
    /** The next command, or the end of the action, reports what is wrong. */
    const ignoreFailure = (change: Promise<unknown>) => void change.catch(() => undefined);
    const onCommitted = (details: chrome.webNavigation.WebNavigationFramedCallbackDetails) => {
      if (details.tabId !== tabId) return;
      if (details.frameId === 0) navigated = true;
      else void awaitShield(details.frameId);
    };
    chrome.webNavigation.onCommitted.addListener(onCommitted);

    const command: Command = (method, params, sessionId, sending) => this.sessions.gate(tab, method, params, signal, sessionId, sending);
    // Cleanup also runs after Take over, which has ended the action's own signal and its debugger.
    const undo = (method: string, params: JsonObject, own: AbortSignal) => this.sessions.undoGate(tab, attachment, method, params, own);
    // An unanswered request is asked again every 400 ms, for about 3 s and never past the deadline.
    const ask: Ask = async <T>({ frameId, document }: Frame, message: Parameters<OverlayChannel['request']>[2], timeout = PERMIT_REASK_MS): Promise<T> => {
      const started = performance.now();
      let unanswered: unknown = failure('TIMEOUT', 'The input deadline passed.');
      for (let asked = 0; ; asked = performance.now() - started) {
        const wait = askTimeoutMs(asked, timeout, AFTER_STEP.has(message.type) ? Infinity : deadline.remainingMs());
        if (!wait) throw unanswered;
        try {
          return await this.channel.request<T>(tabId, frameId, message, wait, signal, document);
        } catch (error) {
          if (errorCode(error) !== 'TIMEOUT') throw error;
          signal.throwIfAborted();
          unanswered = error;
        }
      }
    };

    const interrupted = (reason: string) => failure('INPUT_INTERRUPTED', `${reason} Check the page before retrying.`);

    const requireControl = () => {
      signal.throwIfAborted();
      const decision = this.registry.decision(space, agent);
      if (decision.kind === 'reject') throw failure(decision.code, decision.message);
      if (decision.kind === 'wait' && !pressing && !keysHeld.size && !state.pressed && !state.touch) throw inputPaused();
      if (navigated) throw failure('PAGE_NAVIGATED', 'The page navigated during the input.');
    };

    const arm = async (frame: Frame) => {
      if (inert.has(frame.document)) return;
      const paint = this.channel.frameIds(tabId).length > 1;
      touched.set(frame.document, frame);
      await ask(frame, { type: 'gate-arm', inert: true, paint, covered: frame.frameId === 0 }, PERMIT_REASK_MS + (paint ? 500 : 0));
      inert.add(frame.document);
    };

    /** With `paint`, Chrome's own choice of a cross-site frame follows it too when this resolves. */
    const setCovered = async (wanted: boolean, paint: boolean) => {
      if (covered === wanted) return;
      covered = undefined;
      const { painted } = await ask<{ painted: boolean }>(this.channel.frame(tabId, 0), { type: 'gate-cover', covered: wanted, paint }, PERMIT_REASK_MS + (paint ? 500 : 0));
      covered = wanted;
      if (!wanted) return;
      coveredAt = performance.now();
      unpainted ||= !painted;
    };

    const destinationFor = async (step: InputStep): Promise<Destination> => {
      const started = performance.now();
      for (;;) {
        requireControl();
        try {
          return await this.route(tab, step, state, ask, deadline, signal);
        } catch (error) {
          const elapsed = performance.now() - started;
          if (errorCode(error) !== 'TIMEOUT' || elapsed > PERMIT_ASK_TOTAL_MS || deadline.expired) throw error;
        }
      }
    };

    const known = new Set<Frame['document']>();
    /** Refuses a document that came after the targets were found. A permit holds for one document, so once for each is enough. */
    const requireTargets = async ({ document }: Frame) => {
      if (!args.documents?.length || known.has(document)) return;
      if (!await this.sessions.hold(tab, args.documents, signal)) {
        if (steps[0].focus?.resumed) throw interrupted('The page navigated while the agent was paused, so the rest of the input was not sent.');
        throw failure('PAGE_NAVIGATED', 'The page or frame of the target navigated before the input.');
      }
      known.add(document);
    };

    // A frozen page (an open JavaScript dialog) cannot answer; its queued commands run once it is answered.
    const bounded = (promise: Promise<unknown>, ms = 1_500) => Promise.race([
      promise.catch(() => undefined), new Promise((resolve) => setTimeout(resolve, ms)),
    ]);
    // Only for the attachment that the action began with: another one has its gate open, and none may come for a mouse.
    const native = createNativeGate({
      open: () => undo('Input.setIgnoreInputEvents', { ignore: false }, signal),
      close: () => undo('Input.setIgnoreInputEvents', { ignore: true }, AbortSignal.timeout(dialogOpen ? 100 : 2_000)),
    });
    /** Chrome gives the page no mouse input during its own drag, so an open gate would not help the Person then. */
    const nativeDrag = () => state.dragData !== undefined && !state.dropped;
    const atDock = () => this.channel.dock(tabId).over && !nativeDrag();
    let dockChanged = Promise.withResolvers<void>();
    let followed = 0;
    let gapAt = performance.now() - FOLLOW_REST_MS;
    const pause = () => this.channel.wait(tabId, MOUSE_EVENT_MS);
    /**
     * Keeps a gap open while the Person's mouse moves. It could reach the Dock and stop before the next gap. A step can
     * take longer than a mouse that rests, so one that has moved since the gap before counts as moving too.
     */
    const followMouse = async () => {
      const { movedAt } = this.channel.dock(tabId);
      const seenAt = movedAt >= gapAt ? performance.now() : movedAt;
      gapAt = performance.now();
      const still = () => performance.now() - Math.max(seenAt, this.channel.dock(tabId).movedAt) >= FOLLOW_REST_MS;
      if (still()) return;
      const from = performance.now();
      const before = followed;
      let asked = false;
      while (followed < MOUSE_FOLLOW_MS && !atDock() && !this.channel.pressingBeside(tabId) && !unshielded.size && !nativeDrag() && !signal.aborted && !deadline.expired) {
        if (!still()) {
          asked = false;
          await pause();
        } else if (asked) {
          // At rest: the next gap waits only for a move after this.
          gapAt = performance.now();
          return;
        } else {
          asked = true;
          // A page that stands still has not told of the moves that wait for it. It has handled them when it has painted.
          await this.channel.request(tabId, 0, { type: 'gate-cover', covered: true, paint: true },
            Math.min(MOUSE_FOLLOW_MS - followed, deadline.remainingMs()), signal).catch(() => undefined);
        }
        followed = before + performance.now() - from;
      }
    };
    /**
     * Asked right before a step closes the gap: the mouse can have set off since it opened, and Chrome can take long to
     * close the gate. Tells whether time has passed, and the step has to start again.
     */
    const followedLate = async () => {
      if (!native.wants('gap') || this.channel.dock(tabId).movedAt < gapAt || followed >= MOUSE_FOLLOW_MS || atDock()
        || unshielded.size || nativeDrag() || (state.pressed && !dragging) || state.touch) return false;
      await followMouse();
      return true;
    };
    /** Lets the Person's mouse in while no permit is there. Only with the blocker up: a page can remove the listeners of a frame. */
    const openGap = async () => {
      if (unpainted || this.channel.pressingBeside(tabId)) return;
      if (!covered) {
        const paint = this.sessions.hasCrossSiteFrames(tab);
        // Such a gap costs the Agent two paints, so it does not come after each step, and lasts for a move of the mouse.
        if (paint && performance.now() - coveredAt < PAINTED_GAP_MS) return;
        try { await setCovered(true, paint); } catch { return; }
        if (unpainted || unshielded.size || nativeDrag()) return;
        await native.want('gap', true).catch(() => undefined);
        if (paint) await pause();
      } else {
        // Waits, so that the next step does not take the opening back before Chrome has got it.
        await native.want('gap', true).catch(() => undefined);
      }
      await followMouse();
    };
    const unwatch = this.channel.watchDock(tabId, () => {
      if (this.channel.pressingBeside(tabId)) ignoreFailure(native.want('gap', false));
      ignoreFailure(native.want('dock', atDock()));
      dockChanged.resolve();
      dockChanged = Promise.withResolvers();
    });
    let held = 0;
    let delayed = -1;
    let pressedAt = 0;
    /** What the last press can still turn into, and whether a move of the Person's mouse came before its release. */
    let canDrag = false;
    let follows = false;
    let personMoved = false;
    let movesHeld = 0;
    /** The press and the release of a click stay together. The Person's press waits for the few ms between them. */
    const dockHoldMs = (step: InputStep) => {
      const { over, overAt, pressed, pressedAt, movedAt } = this.channel.dock(tabId);
      if (state.pressed && !dragging) return 0;
      let until = pressed ? pressedAt + DOCK_HOLD_MS : 0;
      // The gate is closed while a drag starts, and Chrome drops all mouse input during a native drag. So a drag also
      // waits for a mouse that has just come, or that is on its way.
      if (!pressed && dragging && isPress(step)) until = over ? overAt + DOCK_HOLD_MS : movedAt + MOUSE_REST_MS;
      return Math.max(0, Math.min(DOCK_HOLD_MS - held, until - performance.now(), deadline.remainingMs()));
    };
    /** Lets the Person finish their click on the Dock, which most often ends this action. */
    const waitForDock = async (step: InputStep) => {
      // The gate is open all that time.
      if (dockHoldMs(step)) await setCovered(true, this.sessions.hasCrossSiteFrames(tab)).catch(() => undefined);
      for (let left = dockHoldMs(step); left > 0; left = dockHoldMs(step)) {
        const from = performance.now();
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await interruptible(Promise.race([dockChanged.promise, new Promise<void>((resolve) => { timer = setTimeout(resolve, left); })]), signal);
        } finally {
          clearTimeout(timer);
          held += performance.now() - from;
        }
      }
    };

    try {
      // Set first: Chrome can still carry out a command whose answer the action did not wait for.
      gateClosed = true;
      const open = atDock();
      await command('Input.setIgnoreInputEvents', { ignore: !open });
      attachment ??= this.sessions.attachment(tab);
      ignoreFailure(native.want('dock', atDock()));
      await native.begin(open);
      // The first permit is still to come, and on a busy machine that takes long enough for a mouse to reach the Dock.
      await openGap();
      const kept = this.held.get(tab);
      if (kept && kept.attachment === attachment) {
        const present = ({ frame }: HeldDestination) => this.channel.frame(tabId, frame.frameId).document === frame.document;
        state.last = kept.last;
        if (kept.pressed && present(kept.pressed)) state.pressed = kept.pressed;
        if (kept.touch && present(kept.touch)) state.touch = kept.touch;
      }
      if (dragging) await command('Input.setInterceptDrags', { enabled: true });
      await arm(this.channel.frame(tabId, 0));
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
        next = index;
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
        // A step that starts again after the Person's click has had its delay.
        if (step.delayMs && delayed !== index) await interruptible(this.channel.wait(tabId, Math.min(step.delayMs, Math.max(0, deadline.remainingMs()))), signal);
        delayed = index;
        await waitForDock(step);
        if (deadline.expired) break;
        const started = performance.now();
        const destination = await destinationFor(step);
        const { frame } = destination;
        if (!destination.points.length) {
          if ((state.typedIn.get(frame.frameId) ?? frame.document) !== frame.document) {
            throw failure('PAGE_NAVIGATED', 'The frame with the focus navigated during the input.');
          }
          state.typedIn.set(frame.frameId, frame.document);
        }
        // Frames between the top document and the destination must not cover it; only the destination gets a permit.
        for (const each of [...destination.path, ...destination.under?.path ?? []]) await arm(each);
        if (await followedLate()) { index -= 1; continue; }
        if (destination.crossOrigin && isPointerInput(step)) {
          await native.want('gap', false);
          await setCovered(false, true);
        }
        // Only now does no shield on the way cover a cross-site frame from Chrome's own hit test.
        if (destination.crossOrigin && ((dragging && isPress(step)) || step.method === 'Input.dispatchDragEvent')) await this.refuseCrossSite(command, step.params);
        if (step.focus?.check) {
          const noted = this.typingFocus.get(tab);
          const elsewhere = noted && noted.typing !== args.typing ? 'the target of another action'
            : noted?.document && noted.document !== frame.document ? 'another document' : undefined;
          const check = elsewhere ? { ok: false, same: false, description: elsewhere }
            : await ask<{ ok: boolean; same?: boolean; description: string }>(frame, { type: 'gate-check' });
          // What could be cleared can take the text too.
          if (progress.dispatched && !(check.same ?? check.ok)) {
            throw interrupted(`Focus moved to ${check.description} after the field was cleared, so the text was not typed.`);
          }
          if (!progress.dispatched && !check.ok) {
            throw failure('ELEMENT_NOT_ACTIONABLE',
              `Focus moved to ${check.description} before typing. Nothing was typed by this step; check the page and retry.`);
          }
        }
        if (step.focus?.resumed) {
          await requireTargets(frame);
          const noted = this.typingFocus.get(tab);
          const check = noted?.typing === args.typing && noted?.document === frame.document ? await ask<{ same?: boolean; description: string }>(frame, { type: 'gate-check' }) : undefined;
          if (!check?.same) {
            throw failure('ELEMENT_NOT_ACTIONABLE',
              `While the agent was paused the focus moved${check ? ` to ${check.description}` : ''}, so the rest of the input was not sent.`);
          }
        }
        const judged = isPress(step) || printable(step);
        if (judged && this.channel.frameIds(tabId).length > 1) {
          await Promise.all(this.channel.frameIds(tabId).map((frameId) => ask({ frameId }, { type: 'gate-reset' }).catch(() => undefined)));
        }
        if (await followedLate()) { index -= 1; continue; }
        const permit = this.permitFor(step, destination.points);
        if (step.drag === 'native') Object.assign(permit, { kind: 'drag', secret });
        // The top document has no permit when a frame gets the step, but it sees the pointer pass.
        const [point] = pointsOf(step);
        if (point) this.channel.post(tabId, 0, { type: 'agent-point', ...point });
        // From here to the step itself, a Person's input could pass for the Agent's.
        await native.want('gap', false);
        const installedAt = performance.now();
        const { under } = destination;
        let report: PermitReport | undefined;
        let unreported = false;
        /** Set when the browser or the page took so long that too little of the permit is left to send the step. */
        let permitEnded = false;
        const endPermit = () => {
          permitEnded = true;
          return failure('TIMEOUT', 'The input permit expired before the step was sent.');
        };
        let detached: unknown;
        /** Only for this step: the native gate can stay open after it. */
        let sending = false;
        try {
          // An unanswered request may still have installed a permit, so these are revoked too.
          // Asked together: the gate is closed meanwhile, and a slow page takes long for each answer.
          await Promise.all([isPointerInput(step) && setCovered(false, false), ask(frame, { type: 'gate-permit', permit }), requireTargets(frame)]);
          if (under) await ask(under.frame, { type: 'gate-permit', permit: this.permitFor(step, under.points) });
          if (deadline.expired) break;
          if (!permitHasTime(installedAt + permit.lifetimeMs, performance.now())) {
            throw endPermit();
          }
          if (takesFocus(step)) await focusClient.keepFocusThroughPress(space.windowId, () => space.summary.control === 'AGENT_CONTROL', () => sending, dragging ? () => !!state.pressed : undefined);
          requireControl();
          sending = true;
          try {
            await native.want('step', true);
            requireControl();
            if (deadline.expired) break;
            // The Person pressed a button of the Dock since. Their click comes first, and then this step again.
            if (dockHoldMs(step)) { held += performance.now() - started; index -= 1; continue; }
            if (isPress(step)) this.channel.takeHumanButton(tabId);
            // The page judges an event by when Chrome took it, so a step cannot bring a time of its own.
            const { timestamp: _timestamp, ...params } = step.params;
            const sent = command(step.method, params, step.sessionId, () => {
              // Chrome may have ended the debugger since the last command, and then this one had to wait for a new one.
              requireControl();
              if (deadline.expired) throw failure('TIMEOUT', 'The input deadline passed.');
              if (!permitHasTime(installedAt + permit.lifetimeMs, performance.now())) {
                throw endPermit();
              }
              if (!sendingAgain) progress.dispatched += 1;
              sendingAgain = false;
              this.hold(state, step, destination);
              // From here on, a pause waits until what has begun is over.
              if (isPress(step)) { pressing = true; pressedAt = performance.now(); canDrag = follows = personMoved = false; }
              if (step.method === 'Input.dispatchKeyEvent' && step.params.type !== 'keyUp') keysHeld.set(step.params.code ?? step.params.key, frame);
              if (dragging && (isRelease(step) || step.params.type === 'drop')) progress.dragged = true;
            }).then(() => {
              if (isRelease(step)) state.pressed = undefined;
              if (step.params.type === 'touchEnd' || step.params.type === 'touchCancel') state.touch = undefined;
              if (step.params.type === 'drop') state.dropped = true;
            }, (error: unknown) => {
              // Chrome ends the debugger when the page opens another program. The page can still say whether it got the last step.
              if (errorCode(error) !== 'DEBUGGER_DETACHED' || index < steps.length - 1) throw error;
              detached = error;
            });
            await Promise.race([sent, dialogOpened.promise]);
            // Chrome passes a wheel on, from an iframe with no room to the page around it, only after it has answered.
            // Closing the gate before that drops the scroll, so wait until each document it can reach has drawn.
            if (step.params.type === 'mouseWheel' && !dialogOpen) {
              // The scroll needs only the native gate, so the page takes no more wheel from the Person. A busy page may
              // still have the Agent's to handle: it is revoked below, when the document has drawn.
              this.channel.post(tabId, frame.frameId, { type: 'gate-lapse', id: 0 });
              for (const { frameId, document } of [...destination.path].reverse()) {
                if (dialogOpen || navigated || signal.aborted) break;
                await Promise.race([dialogOpened.promise, this.channel.request(tabId, frameId, { type: 'gate-arm', inert: true, paint: true }, 900, signal, document).catch(() => undefined)]);
              }
            }
          } finally {
            sending = false;
            await native.want('step', false);
          }
          // Chrome answers a touch move that the page cannot cancel before the page gets it, with its next drawing.
          if (step.params.type === 'touchMove' && !dialogOpen) {
            await Promise.race([dialogOpened.promise, this.channel.request(tabId, frame.frameId, { type: 'gate-arm', inert: true, paint: true }, 900, signal, frame.document).catch(() => undefined)]);
          }
          if (step.method === 'Input.dispatchMouseEvent' && isPoint(step.params) && typeof step.params.type === 'string'
            && !signal.aborted && !navigated && this.registry.decision(space, agent).kind === 'run') {
            this.channel.post(tabId, 0, { type: 'cursor', ...toPoint(step.params), eventType: step.params.type });
          }
        } catch (error) {
          if (!permitEnded) throw error;
        } finally {
          // The page of an open dialog cannot answer; its permit lapses on its own.
          if (!dialogOpen) {
            const revoke = (from: Frame) => ask<PermitReport>(from, { type: 'gate-revoke' }).catch(() => undefined);
            const gapNext = index + 1 < steps.length && (!state.pressed || (dragging && movesHeld > 0));
            const [reported, other] = await Promise.all([revoke(frame), under && revoke(under.frame),
              // Together with it for the same reason. A blocker that must be painted waits for its own time.
              gapNext && !this.sessions.hasCrossSiteFrames(tab) && setCovered(true, false).catch(() => undefined)]);
            unreported = !reported;
            // The other document can have got the release, but only the first knows of the press.
            report = other && (other.saw || other.refusedLate) ? { ...other, ...(reported && {
              pressTarget: reported.pressTarget ?? other.pressTarget, canDrag: reported.canDrag, followed: reported.followed,
            }) } : reported;
          }
        }
        // Nothing of the step went out, so it starts again under a new permit, until the deadline.
        if (permitEnded) { index -= 1; continue; }
        if (detached && !report?.saw) throw detached;
        // No permit is left, so the Shield takes whatever the Person does, and the overlay sees their mouse come to the
        // Dock. Not in the middle of a click, which a press of theirs could spoil, nor before the page has had the moves
        // that start Chrome's own drag, which any move of theirs prevents.
        movesHeld = state.pressed && !isPress(step) ? movesHeld + 1 : 0;
        canDrag = report?.canDrag ?? canDrag;
        follows ||= !!report?.followed;
        if (isRelease(step)) personMoved = this.channel.dock(tabId).movedAt > pressedAt;
        if (index + 1 < steps.length && !unshielded.size && !nativeDrag() && (!state.pressed || (dragging && (movesHeld > 1 || report?.canDrag === false))) && !dialogOpen) await openGap();
        if (dialogOpen) {
          // What the step started is as far as the input goes; the rest waits for the dialog to be answered.
          progress.total = progress.dispatched;
          progress.confirmed = progress.dispatched;
          break;
        }
        if (report?.refusedLate && canSendAgain(step)) {
          // The page never got it, so it is safe to send again under a new permit, until the deadline.
          sendingAgain = true;
          // The page must not hear of the release of a key whose press it did not get.
          if (step.params.type !== 'keyUp') keysHeld.delete(step.params.code ?? step.params.key);
          index -= 1;
          continue;
        }
        if (step.drag === 'native' && step.params.type === 'drop') {
          // The drag started with a held button; release it where the drop happened.
          try {
            await native.want('step', true);
            await command('Input.dispatchMouseEvent', { type: 'mouseReleased', ...toPoint(step.params), button: 'left', buttons: 0, clickCount: 1 });
            state.pressed = undefined;
          } finally { await native.want('step', false); }
          ignoreFailure(native.want('dock', atDock()));
          if (report?.dropMissing) throw interrupted('The page accepted the drop but did not get it, most likely because a Person\'s mouse moved at that moment.');
        }
        if (report && (!step.drag || report.refusedLate)) await this.judge(tab, step, destination, report, progress, ask);
        // The page may have blocked that button, or the click with it, and cannot say so.
        if (unreported && isRelease(step) && step.params.button === 'left' && !step.drag && this.channel.takeHumanButton(tabId)) {
          throw this.unconfirmed('the click could not be confirmed');
        }
        if (step.drag === 'pointer') await this.channel.wait(tabId, 15);
        if (step.focus?.mark) await this.noteFocus(tab, args.typing, ask, deadline, signal);
        if (step.params.type === 'keyUp') keysHeld.delete(step.params.code ?? step.params.key);
        progress.confirmed += 1;
        results.push({});
      }
      if (dragging && !state.dropped && state.dragData) {
        // A drag the page started late, or one that never reached its drop, is cancelled.
        throw failure('ELEMENT_NOT_ACTIONABLE', 'The page started a drag that could not be dropped there.');
      }
      // Chrome forgets a held button when the mouse moves without one.
      if (dragging && personMoved && !state.dragData && (canDrag || follows)) {
        throw interrupted(canDrag ? 'The page did not start its drag, because a Person\'s mouse moved at that moment.'
          : 'A Person\'s mouse moved during the drag, so Chrome most likely ended it on the way.');
      }
      if (inputOutcome(progress).ok) progress.receipt = { dispatched: progress.dispatched, kind: state.kind };
    } catch (error) {
      failureError = error;
      // A step with a check goes to the element that was noted before, whatever has the focus now.
      if (isInputPaused(error) && progress.confirmed > confirmedBefore && canSendAgain(steps[next]) && !steps[next].focus?.check) {
        await this.noteFocus(tab, args.typing, ask, deadline, signal);
      }
    } finally {
      clearTimeout(timer);
      ended = true;
      chrome.webNavigation.onCommitted.removeListener(onCommitted);
      debuggerApi().onEvent.removeListener(onDebugger);
      // Chrome can have closed the gate although its answer never came.
      attachment ??= this.sessions.attachment(tab);
      progress.expired = deadline.expired;
      // From here on a mouse on the Dock changes nothing: what is open for it stays open, and the action ends open.
      unwatch();
      await bounded(native.want('gap', false), dialogOpen ? 100 : 2_000);
      native.end();
      const failed = failureError !== undefined || !inputOutcome(progress).ok;
      // An action that ends early, or a drag that a dialog cut short, leaves nothing held. One that sent nothing changes nothing.
      // Nor is the release of the Agent's button the Person's, wherever it comes down.
      if (state.last) this.channel.post(tabId, 0, { type: 'agent-point', ...state.last });
      if (progress.dispatched && (failed || dragging)) await bounded(this.letGo(state, undo), dialogOpen ? 100 : 2_500);
      if (failed && keysHeld.size && this.sessions.attachment(tab) === attachment) {
        await bounded(this.letGoOfKeys(tabId, steps.slice(next), keysHeld, undo), dialogOpen ? 100 : 2_500);
      }
      // A page that navigated or a Person who took over ends the attachment or the document, and what was held with it.
      const { last, pressed, touch } = state;
      if (pressed || touch) this.held.set(tab, { last, pressed, touch, attachment });
      else this.held.delete(tab);
      if (dragging) await bounded(undo('Input.setInterceptDrags', { enabled: false }, AbortSignal.timeout(2_000)), dialogOpen ? 100 : 2_000);
      // Restore the shield in every document that was opened, then reopen native input.
      const restore = AbortSignal.timeout(3_000);
      if (dialogOpen) {
        for (const { frameId } of touched.values()) this.channel.post(tabId, frameId, { type: 'gate-arm', id: 0, inert: false });
      } else {
        await Promise.all([...touched.values()].map(({ frameId, document }) =>
          this.channel.request(tabId, frameId, { type: 'gate-arm', inert: false }, 1_000, restore, document).catch(() => undefined)));
      }
      if (gateClosed) await bounded(undo('Input.setIgnoreInputEvents', { ignore: false }, restore), dialogOpen ? 100 : 3_000);
    }

    if (failureError !== undefined) {
      const errCode = errorCode(failureError);
      if (!errCode) throw failureError;
      const message = failureError instanceof Error ? failureError.message : 'The input failed.';
      if (isInputPaused(failureError)) throw failureError;
      const outcome = inputOutcome({ ...progress, error: { code: errCode, message } });
      if (!outcome.ok) throw new ProtocolFailure(outcome.error);
    }
    const outcome = inputOutcome(progress);
    if (!outcome.ok) throw new ProtocolFailure(outcome.error);
    return { dispatched: progress.dispatched, kind: state.kind };
  }

  /** Notes which element has the focus, so that the rest of the typing goes there or nowhere. */
  private async noteFocus(tab: SpaceTab, typing: string | undefined, ask: Ask, deadline: InputDeadline, signal: AbortSignal) {
    this.typingFocus.set(tab, { typing });
    try {
      const { frame } = await this.route(tab, { method: 'Input.insertText', params: {} }, {}, ask, deadline, signal);
      await ask(frame, { type: 'gate-mark' });
      this.typingFocus.set(tab, { typing, document: frame.document });
    } catch { /* The next check asks the page itself, and the rest after a pause is not sent. */ }
  }

  /** Notes what a step presses before it goes to Chrome, which can take it and never answer. */
  private hold(state: Held, step: InputStep, { frame, chain, path }: Destination) {
    const points = pointsOf(step);
    if (step.method === 'Input.dispatchTouchEvent') {
      if (points.length) state.touch = { ...(state.touch ?? { frame, chain, path }), points };
    } else if (points.length && (step.method === 'Input.dispatchMouseEvent' || step.method === 'Input.dispatchDragEvent')) {
      state.last = points[0];
      if (isPress(step)) state.pressed = { frame, chain, path, button: typeof step.params.button === 'string' ? step.params.button : 'left' };
    }
  }

  /** Cancels a native drag that was not dropped, and lets go of a button or a finger. */
  private async letGo(
    state: Held & { dragData?: JsonObject; dropped?: boolean },
    undo: (method: string, params: JsonObject, own: AbortSignal) => Promise<unknown>,
  ) {
    const { last, pressed, touch, dragData } = state;
    // Chrome takes the commands in order, so one that it does not answer must not keep the rest back.
    const send = (method: string, params: JsonObject) => undo(method, params, AbortSignal.timeout(600)).catch(() => undefined);
    const cancelled = dragData && !state.dropped;
    if (!(last && (pressed || cancelled)) && !touch) return;
    state.pressed = undefined;
    state.touch = undefined;
    await send('Input.setIgnoreInputEvents', { ignore: false });
    if (last && cancelled) await send('Input.dispatchDragEvent', { type: 'dragCancel', ...last, data: dragData });
    if (last && pressed) await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...last, button: pressed.button, buttons: 0, clickCount: 1 });
    if (touch) await send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
    // The gate stays open: the burst ends by opening it, and a late command to close it would shut the Person out.
  }

  /** Lets go of the keys that an action held when it ended. With a permit, or the page would not hear of it. */
  private async letGoOfKeys(
    tabId: number, left: InputStep[], held: Map<unknown, Frame>,
    undo: (method: string, params: JsonObject, own: AbortSignal) => Promise<unknown>,
  ) {
    await undo('Input.setIgnoreInputEvents', { ignore: false }, AbortSignal.timeout(600)).catch(() => undefined);
    for (const step of left) {
      const key = step.params.code ?? step.params.key;
      const frame = step.params.type === 'keyUp' && held.get(key);
      if (!frame) continue;
      held.delete(key);
      const { frameId, document } = frame;
      const tell = (message: Parameters<OverlayChannel['request']>[2]) =>
        this.channel.request(tabId, frameId, message, PERMIT_REASK_MS, undefined, document).catch(() => undefined);
      await tell({ type: 'gate-permit', permit: this.permitFor(step, []) });
      await undo(step.method, step.params, AbortSignal.timeout(600)).catch(() => undefined);
      await tell({ type: 'gate-revoke' });
    }
  }

  /** Drag events cannot reach a frame that another process draws, so such a drag would end halfway. */
  private async refuseCrossSite(command: Command, params: JsonObject) {
    if (!isPoint(params)) return;
    const { cssLayoutViewport: view } = await command<{ cssLayoutViewport: { pageX: number; pageY: number } }>('Page.getLayoutMetrics', {});
    const { x, y } = toPoint(params);
    const hit = await command<{ backendNodeId: number }>('DOM.getNodeForLocation', {
      x: Math.floor(x + view.pageX), y: Math.floor(y + view.pageY),
    }).catch((error: unknown) => {
      if (error instanceof Error && /No node found/i.test(error.message)) return undefined;
      throw error;
    });
    if (!hit) return;
    const { node } = await command<{ node: { nodeName: string; contentDocument?: object } }>('DOM.describeNode', { backendNodeId: hit.backendNodeId });
    // Chrome looks into the frames that this process draws, so only their borders give the frame element.
    if (/^i?frame$/i.test(node.nodeName) && !node.contentDocument) {
      throw failure('ELEMENT_NOT_ACTIONABLE', 'Drag events cannot reach a cross-site iframe, so the drag was cancelled. Use browser_evaluate or click-based controls inside that frame.');
    }
  }

  private unconfirmed(detail: string) {
    return failure('INPUT_INTERRUPTED', `The page got the press and release, but ${detail}. A Person's mouse input may have interfered. Check the page before retrying.`);
  }

  private withMark(data: JsonObject, secret: string): JsonObject {
    const items = Array.isArray(data.items) ? data.items : [];
    return { ...data, items: [...items, { mimeType: DRAG_MARK, data: secret }] };
  }

  private permitFor(step: InputStep, points: Point[]): Permit {
    const base = { lifetimeMs: PERMIT_LIFETIME_MS, x: points[0]?.x, y: points[0]?.y };
    const { params } = step;
    switch (step.method) {
      case 'Input.dispatchMouseEvent':
        if (params.type === 'mouseWheel') return { ...base, kind: 'wheel' };
        return {
          ...base, kind: 'mouse', button: BUTTONS[String(params.button)],
          press: params.type === 'mousePressed' ? 'down' : params.type === 'mouseReleased' ? 'up' : 'move',
        };
      case 'Input.dispatchKeyEvent': return { lifetimeMs: PERMIT_LIFETIME_MS, kind: 'key', press: params.type === 'keyUp' ? 'up' : 'down', key: typeof params.key === 'string' ? params.key : undefined, modifiers: Number(params.modifiers ?? 0) & 15 };
      case 'Input.insertText':
      case 'Input.imeSetComposition': return { lifetimeMs: PERMIT_LIFETIME_MS, kind: 'text' };
      case 'Input.dispatchTouchEvent': return { ...base, kind: 'touch', touches: points };
      case 'Input.synthesizeTapGesture': return { ...base, kind: params.gestureSourceType === 'mouse' ? 'mouse' : 'touch' };
      case 'Input.emulateTouchFromMouseEvent': return { ...base, kind: 'touch' };
      case 'Input.synthesizeScrollGesture': return { ...base, kind: params.gestureSourceType === 'touch' ? 'touch' : 'wheel' };
      default: return { ...base, kind: 'mouse', press: 'move' };
    }
  }

  private async route(
    tab: SpaceTab, step: InputStep, held: Held, ask: Ask, deadline: InputDeadline, signal: AbortSignal,
  ): Promise<Destination> {
    const { tabId } = tab;
    let frame = this.channel.frame(tabId, 0);
    const chain: Box[] = [];
    const path = [frame];
    const owner = routeInputDocument(step, {
      documents: [], top: 'focus', hit: 'hit', capturedPointer: held.pressed && 'pressed', ongoingTouch: held.touch && 'touch',
    });
    let points = pointsOf(step);
    if (!points.length && owner === 'touch') points = held.touch!.points;
    const enter = async (nonce: string, unanswered: string) => {
      const next = await this.channel.claim(tabId, nonce, Math.min(PERMIT_REASK_MS, deadline.remainingMs()), signal);
      if (!next) throw failure('TIMEOUT', unanswered);
      frame = next;
      path.push(frame);
    };
    if (owner === 'focus' || !points.length) {
      for (let depth = 0; depth < MAX_FRAME_DEPTH; depth += 1) {
        const result = await ask<HitResult>(frame, { type: 'gate-focus' });
        if (result.kind !== 'frame') return { frame, points: [], chain, interactive: result.kind === 'page' ? result.interactive : true, path };
        await enter(result.nonce, 'The focused frame did not answer.');
      }
      return { frame, points: [], chain, interactive: true, path };
    }
    const start = owner === 'pressed' ? held.pressed : owner === 'touch' ? held.touch : undefined;
    if (start) {
      for (const box of start.chain) points = points.map((point) => toFramePoint(point, box, true) ?? point);
      const destination = { frame: start.frame, points, chain: start.chain, interactive: true, path: start.path };
      if (this.channel.frameIds(tabId).length < 2 || !pointsOf(step).length) return destination;
      const under = await this.route(tab, step, {}, ask, deadline, signal).catch((error: unknown) => {
        // The touch does not go there, so a frame that does not answer is no reason to stop it.
        if (owner === 'touch' && errorCode(error) === 'TIMEOUT') return destination;
        throw error;
      });
      // The frame may have moved since.
      if (under.frame.document === destination.frame.document) return under;
      return owner === 'touch' ? destination : { ...destination, under };
    }
    let crossOrigin = false;
    for (let depth = 0; depth < MAX_FRAME_DEPTH; depth += 1) {
      const result = await ask<HitResult>(frame, { type: 'gate-hit', ...points[0] });
      if (result.kind !== 'frame') return { frame, points, chain, interactive: result.kind === 'page' ? result.interactive : true, path, crossOrigin };
      const { box, nonce } = result;
      // The border and padding of a frame belong to the document around it.
      if (!toFramePoint(points[0], box)) return { frame, points, chain, interactive: false, path, crossOrigin };
      crossOrigin ||= !result.sameOrigin;
      await enter(nonce, 'The frame under the pointer did not answer.');
      chain.push(box);
      points = points.map((point) => toFramePoint(point, box, true)!);
    }
    return { frame, points, chain, interactive: true, path, crossOrigin };
  }

  private async judge(
    tab: SpaceTab, step: InputStep, destination: Destination, report: PermitReport, progress: InputProgress,
    ask: Ask,
  ) {
    if (report.refusedLate) {
      throw failure('INPUT_INTERRUPTED', 'The page was too busy to take the last input in time, so it did not get it. Check the page before you retry.');
    }
    if ((isPress(step) || printable(step)) && report.seenSinceArm === 0 && destination.interactive && !report.lateOverlay) {
      const others = await Promise.all(this.channel.frameIds(tab.tabId).map((frameId) =>
        ask<{ seenSinceArm: number; lateOverlay: boolean }>({ frameId }, { type: 'gate-seen' }).catch(() => undefined)));
      const anySeen = others.some((entry) => !entry || entry.seenSinceArm > 0 || entry.lateOverlay);
      if (!anySeen) {
        throw failure('INPUT_BLOCKED', inputBlockedMessage(progress.dispatched > 1));
      }
    }
    // Every other document refuses the press, and so does the Dock.
    if (isPress(step) && !report.pressed && destination.interactive && !report.lateOverlay) {
      throw failure('INPUT_INTERRUPTED', 'The press did not arrive where it was aimed, most likely because something moved or opened there at that moment. Check the page before retrying.');
    }
    const release = isRelease(step) && step.params.button === 'left' && !step.drag && report.pressTarget !== undefined;
    if (release && !report.clicked) {
      const same = report.pressTarget === report.releaseTarget;
      const detail = same && report.humanButtons === 0
        ? 'no click event reached the page'
        : 'the click could not be confirmed';
      throw this.unconfirmed(detail);
    }
  }
}
