import { askTimeoutMs, createInputDeadline, inputOutcome, inputPaused, isInputPaused, permitHasTime, PERMIT_LIFETIME_MS, PERMIT_REASK_MS } from '../../../shared/input-deadline.ts';
import type { InputDeadline, InputProgress } from '../../../shared/input-deadline.ts';
import { inputBlockedMessage } from '../../../shared/input-blocked.ts';
import type { FirefoxInput } from '../../../shared/firefox-commands.ts';
import { ProtocolFailure } from '../../../shared/protocol-error.ts';
import type { InputDocument, InputStep, JsonObject, OperationArgs } from '../../../shared/protocol.ts';
import type { HitResult, Permit, PermitReport } from '../overlay-messages.ts';
import { errorCode, failure } from './failure.ts';
import { dialogInTheWay, FirefoxDialogs } from './firefox-observation.ts';
import { toFramePoint } from './frame-input-routing.ts';
import type { Frame, OverlayChannel } from './overlay-channel.ts';
import { interruptible } from './space-queue.ts';
import type { Agent, SpaceRegistry, SpaceTab } from './spaces.ts';

interface Point { x: number; y: number }
type Ask = <T>(frame: Frame, message: Parameters<OverlayChannel['request']>[2], timeout?: number) => Promise<T>;
export type SendInput = (
  input: FirefoxInput, frameId: number | undefined, documents: InputDocument[] | undefined, signal: AbortSignal,
) => Promise<unknown>;

/** What goes out in one command, under one permit: what the Agent means as one move, click, wheel turn or key press. */
export interface InputGroup {
  /** The steps of the batch that it is made of. */
  steps: InputStep[];
  input: FirefoxInput;
  permit: Permit;
}

const BUTTONS = { left: 0, middle: 1, right: 2 } as const;
const MAX_FRAME_DEPTH = 10;
/** How long an action waits for the Person to finish a click on the Dock. */
const DOCK_HOLD_MS = 1_000;

const nativeDrag = 'Firefox cannot finish a native HTML5 drag: it ends one without a drop.';

const unavailable = () => failure('UNSUPPORTED', 'This input is unavailable in Firefox.');
const at = ({ params }: InputStep) => ({ x: Number(params.x), y: Number(params.y) });
const mouse = (step: InputStep | undefined, type: string) =>
  step?.method === 'Input.dispatchMouseEvent' && step.params.type === type;
const isDown = ({ params }: InputStep) => params.type === 'keyDown' || params.type === 'rawKeyDown';

export function groupInput(steps: InputStep[]): InputGroup[] {
  const groups: InputGroup[] = [];
  const add = (from: number, to: number, input: FirefoxInput, permit: Omit<Permit, 'lifetimeMs'>) =>
    groups.push({ steps: steps.slice(from, to), input, permit: { lifetimeMs: PERMIT_LIFETIME_MS, ...permit } });
  for (let index = 0; index < steps.length;) {
    const step = steps[index];
    // The drag events of Chrome. Firefox drags with the pointer only.
    if (step.drag === 'native') throw unavailable();
    if (step.method === 'Input.dispatchKeyEvent') {
      // From the first key that goes down until all are up again.
      const held = new Set<unknown>();
      let end = index;
      do {
        const each = steps[end];
        if (each.method !== 'Input.dispatchKeyEvent') break;
        if (isDown(each)) held.add(each.params.key);
        else held.delete(each.params.key);
        end += 1;
      } while (held.size && end < steps.length);
      const keys = steps.slice(index, end).map((each) => ({
        type: isDown(each) ? 'keydown' as const : 'keyup' as const, key: String(each.params.key), modifiers: Number(each.params.modifiers ?? 0) & 15,
      }));
      add(index, end, { type: 'key', events: keys.map(({ type, key }) => ({ down: type === 'keydown', key })) }, { kind: 'key', keys });
      index = end;
      continue;
    }
    if (mouse(step, 'mouseWheel')) {
      const { x, y } = at(step);
      add(index, index + 1, { type: 'wheel', x, y, dx: Number(step.params.deltaX), dy: Number(step.params.deltaY) }, { kind: 'wheel', x, y });
      index += 1;
      continue;
    }
    // The move to the place of a press belongs to the click.
    const press = mouse(step, 'mousePressed') ? index
      : mouse(step, 'mouseMoved') && mouse(steps[index + 1], 'mousePressed') ? index + 1 : undefined;
    if (press !== undefined) {
      let end = press;
      let count = 0;
      while (mouse(steps[end], 'mousePressed') && mouse(steps[end + 1], 'mouseReleased')) { end += 2; count += 1; }
      // A press whose release comes after moves: the start of a drag.
      const held = !count && steps[press + 1]?.drag === 'pointer';
      if (!count && !held) throw unavailable();
      const { x, y } = at(steps[press]);
      const button = BUTTONS[steps[press].params.button as keyof typeof BUTTONS];
      if (held) {
        add(index, press + 1, { type: 'press', x, y, button }, { kind: 'mouse', press: 'down', button, x, y });
        index = press + 1;
        continue;
      }
      add(index, end, { type: 'click', x, y, button, count }, { kind: 'mouse', press: 'click', button, count, x, y });
      index = end;
      continue;
    }
    if (step.drag === 'pointer' && (mouse(step, 'mouseReleased') || mouse(step, 'mouseMoved'))) {
      const { x, y } = at(step);
      const button = BUTTONS[step.params.button as keyof typeof BUTTONS];
      if (mouse(step, 'mouseReleased')) {
        add(index, index + 1, { type: 'release', x, y, button }, { kind: 'mouse', press: 'up', button, x, y });
      } else add(index, index + 1, { type: 'move', x, y }, { kind: 'mouse', press: 'move', x, y });
      index += 1;
      continue;
    }
    if (mouse(step, 'mouseMoved') && !Number(step.params.buttons ?? 0)) {
      const { x, y } = at(step);
      add(index, index + 1, { type: 'move', x, y }, { kind: 'mouse', press: 'move', x, y });
      index += 1;
      continue;
    }
    throw unavailable();
  }
  return groups;
}

interface Destination {
  frame: Frame;
  path: Frame[];
  /** In the frame's own coordinates. Keys have none. */
  point?: Point;
  interactive: boolean;
  tag?: string;
  draggable?: boolean;
  /** A frame on the way has another origin, so another process may draw it. */
  crossOrigin?: boolean;
}

/**
 * The input of Firefox. Nothing there can drop all input to a page, so every document on the way stays armed for the
 * whole batch, the blocker of the top document stays up with a hole at the Agent's pointer, and each step goes out
 * under its own permit.
 */
export class FirefoxInputGate {
  private readonly registry: SpaceRegistry;
  private readonly channel: OverlayChannel;
  private readonly typingFocus = new WeakMap<SpaceTab, { typing?: string; document?: Frame['document'] }>();

  constructor(registry: SpaceRegistry, channel: OverlayChannel) {
    this.registry = registry;
    this.channel = channel;
  }

  async batch(
    agent: Agent, tab: SpaceTab, args: OperationArgs['input.batch'], signal: AbortSignal, progress: InputProgress, send: SendInput,
    /** Looks at the tab as it is now, and throws if the Agent may not work on it. */
    inspect: () => Promise<unknown>,
    dialogs = new FirefoxDialogs(),
  ) {
    const { tabId, space } = tab;
    const groups = groupInput(args.steps);
    if (dialogs.has(tabId)) throw dialogInTheWay();
    // A dialog freezes its page, so a step that opens one cannot finish, and its page cannot answer, until it is closed.
    const done = new AbortController();
    let dialogOpen = false;
    const dialogOpened = dialogs.opened(tabId, done.signal).then(() => { dialogOpen = true; });
    const unlessDialog = <T>(run: Promise<T>) => {
      void run.catch(() => undefined);
      return Promise.race([run, dialogOpened.then(() => { throw dialogInTheWay(); })]);
    };
    /** While a drag holds its button: the document that got the press gets the rest, as the browser delivers it. */
    let held: {
      destination: Destination; offset: Point; at: Point; direct?: number; button: 0 | 1 | 2;
    } | undefined;
    const deadline = createInputDeadline(args.deadlineMs ?? 10_000);
    const timer = setTimeout(() => deadline.expire(), deadline.remainingMs());
    const touched = new Map<Frame['document'], Frame>();
    const armed = new Set<Frame['document']>();
    let navigated = false;
    const onCommitted = (details: chrome.webNavigation.WebNavigationFramedCallbackDetails) => {
      if (details.tabId === tabId && details.frameId === 0) navigated = true;
    };
    chrome.webNavigation.onCommitted.addListener(onCommitted);

    // An unanswered request is asked again, never past the deadline. After a step has gone out it is asked for 3 s.
    const ask: Ask = async <T>({ frameId, document }: Frame, message: Parameters<OverlayChannel['request']>[2], timeout = PERMIT_REASK_MS): Promise<T> => {
      const after = message.type === 'gate-revoke' || message.type === 'gate-seen';
      const started = performance.now();
      let unanswered: unknown = failure('TIMEOUT', 'The input deadline passed.');
      for (;;) {
        const wait = after ? askTimeoutMs(performance.now() - started, timeout, Infinity) : Math.min(timeout, deadline.remainingMs());
        if (wait <= 0) throw unanswered;
        try {
          return await unlessDialog(this.channel.request<T>(tabId, frameId, message, wait, signal, document));
        } catch (error) {
          if (errorCode(error) !== 'TIMEOUT') throw error;
          signal.throwIfAborted();
          unanswered = error;
        }
      }
    };
    const requireControl = () => {
      signal.throwIfAborted();
      const decision = this.registry.decision(space, agent);
      if (decision.kind === 'reject') throw failure(decision.code, decision.message);
      // Nothing is held between steps, so a pause takes effect there.
      if (decision.kind === 'wait') {
        // A button cannot stay down while the Person waits for the Agent.
        if (held) throw failure('ELEMENT_NOT_ACTIONABLE', 'The Agent was paused during the drag, so the button was let go. Check the page before retrying.');
        throw inputPaused();
      }
      if (navigated) throw failure('PAGE_NAVIGATED', 'The page navigated during the input.');
    };
    const arm = async (frame: Frame) => {
      if (armed.has(frame.document)) return;
      touched.set(frame.document, frame);
      // The wheel and the pointer go by what is painted, so a blocker that was lowered is waited for.
      await ask(frame, { type: 'gate-arm', inert: true, covered: frame.frameId === 0, paint: frame.frameId !== 0 });
      armed.add(frame.document);
    };

    // `args.steps` is what was still to be sent when this run began, `progress` counts the whole batch.
    const confirmedBefore = progress.confirmed;
    let failureError: unknown;
    let documents = args.documents;
    const typedIn = new Map<number, Frame['document']>();
    try {
      await arm(this.channel.frame(tabId, 0));
      requireControl();
      if (args.label !== undefined && space.summary.statusText !== args.label) {
        space.summary.statusText = args.label;
        this.registry.changed(space);
      }
      this.channel.post(tabId, 0, { type: 'action-label', label: args.label });
      let delayed = -1;
      for (let index = 0; index < groups.length; index += 1) {
        const { steps: [first, ...others], input, permit } = groups[index];
        const count = others.length + 1;
        requireControl();
        if (deadline.expired) break;
        if (first.delayMs && delayed !== index) {
          await interruptible(this.channel.wait(tabId, Math.min(first.delayMs, deadline.remainingMs())), signal);
        }
        delayed = index;
        const point = input.type === 'key' || input.type === 'release-all' ? undefined : { x: input.x, y: input.y };
        // The Person's click on the Dock comes first.
        for (const from = performance.now(); point && this.channel.dock(tabId).pressed && performance.now() - from < DOCK_HOLD_MS && !deadline.expired;) {
          await interruptible(new Promise((resolve) => setTimeout(resolve, 20)), signal);
        }
        const destination = held && point
          ? { ...held.destination, point: { x: point.x - held.offset.x, y: point.y - held.offset.y } }
          : await this.route(tab, point, ask, deadline, signal);
        if (input.type === 'press' && destination.draggable) {
          throw failure('UNSUPPORTED', `The page marks the source for HTML5 drag-and-drop. ${nativeDrag} Nothing was done. Use browser_click or other controls of the page.`);
        }
        const { frame } = destination;
        if (!point) {
          if ((typedIn.get(frame.frameId) ?? frame.document) !== frame.document) {
            throw failure('PAGE_NAVIGATED', 'The frame with the focus navigated during the input.');
          }
          typedIn.set(frame.frameId, frame.document);
        }
        for (const each of destination.path) await arm(each);
        if (first.focus?.check) {
          const noted = this.typingFocus.get(tab);
          const elsewhere = noted && noted.typing !== args.typing ? 'the target of another action'
            : noted?.document && noted.document !== frame.document ? 'another document' : undefined;
          const check = elsewhere ? { ok: false, same: false, description: elsewhere }
            : await ask<{ ok: boolean; same?: boolean; description: string }>(frame, { type: 'gate-check' });
          if (progress.dispatched && !(check.same ?? check.ok)) {
            throw failure('INPUT_INTERRUPTED', `Focus moved to ${check.description} after the field was cleared, so the text was not typed. Check the page before retrying.`);
          }
          if (!progress.dispatched && !check.ok) {
            throw failure('ELEMENT_NOT_ACTIONABLE', `Focus moved to ${check.description} before typing. Nothing was typed by this step; check the page and retry.`);
          }
        }
        if (first.focus?.resumed) {
          const noted = this.typingFocus.get(tab);
          const check = noted?.typing === args.typing && noted?.document === frame.document
            ? await ask<{ same?: boolean; description: string }>(frame, { type: 'gate-check' }) : undefined;
          if (!check?.same) {
            throw failure('ELEMENT_NOT_ACTIONABLE',
              `While the agent was paused the focus moved${check ? ` to ${check.description}` : ''}, so the rest of the input was not sent.`);
          }
        }
        // A field that holds one line takes no line break, and Enter would send its form.
        if (first.focus?.newline && destination.tag === 'input') {
          progress.dispatched += count;
          progress.confirmed += count;
          continue;
        }
        // Where the Agent's pointer goes is not the Person's, and the blocker leaves a hole there.
        if (point) {
          this.channel.post(tabId, 0, { type: 'agent-point', ...point });
          await ask(this.channel.frame(tabId, 0), { type: 'gate-cover', covered: true, paint: true });
        }
        const installedAt = performance.now();
        const installed = destination.point ? { ...permit, ...destination.point } : permit;
        let report: PermitReport | undefined;
        let sent = false;
        try {
          await ask(frame, { type: 'gate-permit', permit: installed });
          await inspect();
          // A permit that took long to install starts again.
          if (permitHasTime(installedAt + permit.lifetimeMs, performance.now()) && !deadline.expired) {
            requireControl();
            progress.dispatched += count;
            sent = true;
            // Before it goes out: also a press whose answer never comes can have left the button down.
            if (input.type === 'press' && point && destination.point) {
              held = {
                destination, offset: { x: point.x - destination.point.x, y: point.y - destination.point.y },
                at: destination.point, direct: destination.crossOrigin ? frame.frameId : undefined, button: input.button,
              };
            } else if (held && destination.point) held.at = destination.point;
            try {
              // Firefox does not pass input on to a frame that another process draws, so that frame gets it itself.
              const direct = destination.crossOrigin ? frame.frameId : undefined;
              await Promise.race([send(
                direct !== undefined && destination.point && input.type !== 'key' && input.type !== 'release-all'
                  ? { ...input, ...destination.point } : input,
                direct, documents, signal), dialogOpened]);
            } catch (error) {
              // The Broker found another document, before it sent anything.
              if (documents && errorCode(error) === 'PAGE_NAVIGATED') {
                progress.dispatched -= count;
                throw failure('PAGE_NAVIGATED', 'The page or frame of the target navigated before the input.');
              }
              throw error;
            }
          }
        } finally {
          report = dialogOpen ? undefined : await ask<PermitReport>(frame, { type: 'gate-revoke' }).catch(() => undefined);
        }
        if (!sent) { index -= 1; continue; }
        // A release that a dialog holds up has not happened yet.
        if (input.type === 'release' && !dialogOpen) held = undefined;
        if (dialogOpen) {
          // What the step started is as far as the input goes; the rest waits for the dialog to be answered.
          progress.total = progress.dispatched;
          progress.confirmed = progress.dispatched;
          break;
        }
        if (point && !navigated) {
          this.channel.post(tabId, 0, { type: 'cursor', ...point, eventType: input.type === 'wheel' ? 'mouseWheel' : 'mouseMoved' });
        }
        // The page got none of it, so it is safe to send again under a new permit, until the deadline.
        if (report?.refusedLate) {
          progress.dispatched -= count;
          if (deadline.expired) break;
          index -= 1;
          continue;
        }
        // The input is bound to its document until a press has gone out. From then on the browser tells of a navigation,
        // which may well be what the press was for.
        if (input.type === 'click' || input.type === 'key' || input.type === 'press') documents = undefined;
        if (held && report?.dragStarted) {
          throw failure('UNSUPPORTED', `The page started a native HTML5 drag, so nothing was dropped. ${nativeDrag}`);
        }
        if (report) await this.judge(tab, input, destination, report, progress, ask);
        if (input.type === 'release') progress.dragged = true;
        if (first.focus?.mark || groups[index].steps.some((step) => step.focus?.mark)) {
          await this.noteFocus(tab, args.typing, ask, deadline, signal);
        }
        progress.confirmed += count;
      }
      if (inputOutcome(progress).ok) progress.receipt = { dispatched: progress.dispatched, kind: 'pointer' };
    } catch (error) {
      failureError = error;
      const next = progress.confirmed - confirmedBefore;
      if (isInputPaused(error) && next && args.steps[next]?.method === 'Input.dispatchKeyEvent' && !args.steps[next].focus?.check) {
        await this.noteFocus(tab, args.typing, ask, deadline, signal);
      }
    } finally {
      clearTimeout(timer);
      chrome.webNavigation.onCommitted.removeListener(onCommitted);
      progress.expired = deadline.expired;
      // A drag that ended early leaves nothing held, also after Take over, Stop or a dialog.
      if (held) {
        // So that the page hears of the release, also while the Shield is up. A frozen page cannot take a permit.
        if (!dialogOpen) {
          const { at: { x, y }, button, destination: { frame: { frameId, document } } } = held;
          await this.channel.request(tabId, frameId, {
            type: 'gate-permit', permit: { kind: 'mouse', press: 'up', x, y, button, lifetimeMs: 2_000 },
          }, 500, AbortSignal.timeout(1_000), document).catch(() => undefined);
        }
        await send({ type: 'release-all' }, held.direct, undefined, AbortSignal.timeout(2_000)).catch(() => undefined);
      }
      done.abort();
      const restore = AbortSignal.timeout(3_000);
      if (dialogOpen) {
        // The frozen page hears this once the dialog is closed.
        for (const { frameId } of touched.values()) this.channel.post(tabId, frameId, { type: 'gate-arm', id: 0, inert: false });
      } else {
        await Promise.all([...touched.values()].map(({ frameId, document }) =>
          this.channel.request(tabId, frameId, { type: 'gate-arm', inert: false }, 1_000, restore, document).catch(() => undefined)));
      }
    }

    if (failureError !== undefined) {
      const code = errorCode(failureError);
      if (!code || isInputPaused(failureError)) throw failureError;
      const message = failureError instanceof Error ? failureError.message : 'The input failed.';
      const outcome = inputOutcome({ ...progress, error: { code, message } });
      if (!outcome.ok) throw new ProtocolFailure(outcome.error);
    }
    const outcome = inputOutcome(progress);
    if (!outcome.ok) throw new ProtocolFailure(outcome.error);
    return { dispatched: progress.dispatched, kind: 'pointer' as const };
  }

  /** The document that gets the step: the one under the point, or the one with the focus. */
  private async route(tab: SpaceTab, point: Point | undefined, ask: Ask, deadline: InputDeadline, signal: AbortSignal): Promise<Destination> {
    const { tabId } = tab;
    let frame = this.channel.frame(tabId, 0);
    const path = [frame];
    let crossOrigin = false;
    for (let depth = 0; depth < MAX_FRAME_DEPTH; depth += 1) {
      const result = await ask<HitResult>(frame, point ? { type: 'gate-hit', ...point } : { type: 'gate-focus' });
      if (result.kind === 'none') return { frame, path, point, interactive: true, crossOrigin };
      if (result.kind === 'page') {
        return { frame, path, point, interactive: result.interactive, tag: result.tag, draggable: result.draggable, crossOrigin };
      }
      // The border and padding of a frame belong to the document around it.
      const inside: Point | undefined = point && (toFramePoint(point, result.box) ?? undefined);
      if (point && !inside) return { frame, path, point, interactive: false, crossOrigin };
      const next = await this.channel.claim(tabId, result.nonce, Math.min(PERMIT_REASK_MS, deadline.remainingMs()), signal);
      if (!next) throw failure('TIMEOUT', 'The frame did not answer.');
      crossOrigin ||= !result.sameOrigin;
      frame = next;
      path.push(frame);
      point = inside;
    }
    return { frame, path, point, interactive: true, crossOrigin };
  }

  private async judge(
    tab: SpaceTab, input: FirefoxInput, destination: Destination, report: PermitReport, progress: InputProgress, ask: Ask,
  ) {
    if (input.type === 'release' && report.releaseTarget === undefined) {
      throw failure('INPUT_INTERRUPTED', 'The release of the drag did not arrive at the page, most likely because a Person was dragging something there. Check the page before retrying.');
    }
    const press = input.type === 'click' || input.type === 'key' || input.type === 'press';
    if (!press || !destination.interactive || report.lateOverlay) return;
    if (report.seenSinceArm === 0) {
      const others = await Promise.all(this.channel.frameIds(tab.tabId).map((frameId) =>
        ask<{ seenSinceArm: number; lateOverlay: boolean }>({ frameId }, { type: 'gate-seen' }).catch(() => undefined)));
      if (!others.some((entry) => !entry || entry.seenSinceArm > 0 || entry.lateOverlay)) {
        throw failure('INPUT_BLOCKED', inputBlockedMessage(progress.dispatched > 1));
      }
    }
    if (input.type === 'press' && !report.pressed) {
      throw failure('INPUT_INTERRUPTED', 'The press did not arrive where it was aimed. Check the page before retrying.');
    }
    if (input.type !== 'click') return;
    if (report.pressed && report.presses < input.count) {
      throw failure('INPUT_INTERRUPTED', `Only ${report.presses} of ${input.count} presses arrived where they were aimed. Check the page before retrying.`);
    }
    if (!report.pressed) {
      throw failure('INPUT_INTERRUPTED', 'The press did not arrive where it was aimed, most likely because something moved or opened there at that moment. Check the page before retrying.');
    }
    if (input.button === 0 && report.pressTarget !== undefined && (!report.clicked || input.count > 1 && report.clicks < input.count)) {
      throw failure('INPUT_INTERRUPTED', `The page got the press and release, but ${report.pressTarget === report.releaseTarget && !report.humanButtons
        ? 'no click event reached the page' : 'the click could not be confirmed'}. A Person's mouse input may have interfered. Check the page before retrying.`);
    }
  }

  /** Notes which element has the focus, so that the rest of the typing goes there or nowhere. */
  private async noteFocus(tab: SpaceTab, typing: string | undefined, ask: Ask, deadline: InputDeadline, signal: AbortSignal) {
    this.typingFocus.set(tab, { typing });
    try {
      const { frame } = await this.route(tab, undefined, ask, deadline, signal);
      await ask(frame, { type: 'gate-mark' });
      this.typingFocus.set(tab, { typing, document: frame.document });
    } catch { /* The next check asks the page itself, and the rest after a pause is not sent. */ }
  }
}
