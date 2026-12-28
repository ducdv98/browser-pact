import type { ActivityUpdate, AgentPoint, DockFocus, DockPointer, GateRequest, MouseInFrame, OverlayQuery, OverlayRequest, PickMode, RecordingMode } from '../overlay-messages.ts';
import { failure } from './failure.ts';

interface Pending {
  port: chrome.runtime.Port;
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
}
/** The overlay's port, which lives as long as its document. */
export type FrameDocument = chrome.runtime.Port;
export interface Frame { frameId: number; document?: FrameDocument }
/** A claim nobody took by then belongs to a request that has ended. */
const CLAIM_LIFETIME_MS = 5_000;
/** A Person who types does not click. Their key could pass for the Agent's if the gate stayed open around its permit. */
const TYPING_MS = 1_000;
/** How long after a Person's press beside the Dock the gate stays closed between steps. */
const PRESSING_MS = 150;
type Without<T, K extends string> = T extends unknown ? Omit<T, K> : never;

/** Request and reply messages between the service worker and the overlay of each frame. */
export class OverlayChannel {
  private readonly frames = new Map<number, Map<number, chrome.runtime.Port>>();
  private readonly pending = new Map<number, Pending>();
  private readonly claims = new Map<string, Frame>();
  private claimed = Promise.withResolvers<void>();
  private readonly humanButtons = new Set<number>();
  /** The Person's mouse on the Dock of each tab, until its document goes away. */
  private readonly docks = new Map<number, DockPointer & { overAt: number; pressedAt: number }>();
  private readonly movedAt = new Map<number, number>();
  private readonly pressedBesideAt = new Map<number, number>();
  private readonly typing = new Map<number, ReturnType<typeof setTimeout>>();
  private readonly dockWatchers = new Map<number, () => void>();
  private readonly recordingMode: (tabId: number) => RecordingMode;
  private nextId = 0;

  constructor(recordingMode: (tabId: number) => RecordingMode = () => null) {
    this.recordingMode = recordingMode;
  }

  register(tabId: number, frameId: number, port: chrome.runtime.Port) {
    let frames = this.frames.get(tabId);
    if (!frames) { frames = new Map(); this.frames.set(tabId, frames); }
    frames.set(frameId, port);
    if (frameId === 0) this.setDock(tabId);
    port.onDisconnect.addListener(() => {
      if (frames.get(frameId) === port) {
        frames.delete(frameId);
        if (frameId === 0) { this.setDock(tabId); this.movedAt.delete(tabId); this.pressedBesideAt.delete(tabId); }
      }
      if (!frames.size && this.frames.get(tabId) === frames) this.frames.delete(tabId);
      for (const request of this.pending.values()) {
        if (request.port === port) {
          request.reject(failure('PAGE_NAVIGATED', 'The overlay document went away.'));
        }
      }
    });
    const mode = frameId === 0 ? this.recordingMode(tabId) : null;
    if (mode !== null) {
      try { port.postMessage({ type: 'record-mode', mode }); } catch { /* the frame is going away */ }
    }
  }

  frameIds(tabId: number) {
    return [...(this.frames.get(tabId)?.keys() ?? [])];
  }

  frame(tabId: number, frameId: number): Frame {
    return { frameId, document: this.frames.get(tabId)?.get(frameId) };
  }

  /** Whether a Person used a mouse button while the Agent held one, since the last call. */
  takeHumanButton(tabId: number) {
    return this.humanButtons.delete(tabId);
  }

  dock(tabId: number) {
    const dock = this.docks.get(tabId) ?? { over: false, pressed: false, overAt: 0, pressedAt: 0 };
    return { ...dock, over: dock.over && (dock.pressed || !this.typing.has(tabId)), movedAt: this.movedAt.get(tabId) ?? -Infinity };
  }

  /** Whether the Person is clicking on the page. Each click that the gate lets in costs the page time that the Agent needs. */
  pressingBeside(tabId: number) {
    return performance.now() - (this.pressedBesideAt.get(tabId) ?? -Infinity) < PRESSING_MS;
  }

  /** Calls back when the Person's mouse comes to or leaves the Dock, or uses it. Returns what ends that. */
  watchDock(tabId: number, changed: () => void) {
    this.dockWatchers.set(tabId, changed);
    return () => { if (this.dockWatchers.get(tabId) === changed) this.dockWatchers.delete(tabId); };
  }

  private setDock(tabId: number, pointer?: DockPointer) {
    const before = this.docks.get(tabId);
    const now = performance.now();
    if (pointer) this.docks.set(tabId, { ...pointer, overAt: before?.over ? before.overAt : now, pressedAt: before?.pressed ? before.pressedAt : now });
    else this.docks.delete(tabId);
    this.dockWatchers.get(tabId)?.();
  }

  handle(tabId: number, frameId: number, port: chrome.runtime.Port, message: OverlayRequest) {
    if (this.frames.get(tabId)?.get(frameId) !== port) return;
    if (message.type === 'gate-reply') {
      const request = this.pending.get(message.id);
      if (request?.port === port) request.resolve(message.result);
    } else if (message.type === 'claimed') {
      const key = `${tabId}:${message.nonce}`;
      this.claims.set(key, { frameId, document: port });
      setTimeout(() => this.claims.delete(key), CLAIM_LIFETIME_MS);
      this.claimed.resolve();
      this.claimed = Promise.withResolvers();
    } else if (message.type === 'human-button') {
      this.humanButtons.add(tabId);
    } else if (message.type === 'mouse-moved') {
      this.movedAt.set(tabId, performance.now());
      if (frameId !== 0) this.post(tabId, 0, { type: 'mouse-in-frame', at: message.at });
    } else if (message.type === 'human-press') {
      if (!message.acting) return;
      this.pressedBesideAt.set(tabId, performance.now());
      this.dockWatchers.get(tabId)?.();
    } else if (message.type === 'human-key') {
      clearTimeout(this.typing.get(tabId));
      this.typing.set(tabId, setTimeout(() => {
        this.typing.delete(tabId);
        this.dockWatchers.get(tabId)?.();
      }, TYPING_MS));
      this.dockWatchers.get(tabId)?.();
    } else if (message.type === 'dock-pointer' && frameId === 0) {
      this.setDock(tabId, { over: message.over, pressed: message.pressed });
    }
  }

  /** Asks one frame. With `document`, a document that has replaced it since is not asked. */
  request<T = unknown>(tabId: number, frameId: number, message: Without<OverlayQuery, 'id'>, timeoutMs: number, signal?: AbortSignal, document?: FrameDocument): Promise<T> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    const port = this.frames.get(tabId)?.get(frameId);
    if (!port || (document && port !== document)) return Promise.reject(failure('PAGE_NAVIGATED', 'The frame has no overlay; it may have navigated.'));
    const id = ++this.nextId;
    return new Promise<T>((resolve, reject) => {
      const cleanup = () => {
        this.pending.delete(id);
        clearTimeout(timer);
        signal?.removeEventListener('abort', stop);
      };
      const fail = (reason: unknown) => { cleanup(); reject(reason); };
      const stop = () => fail(signal?.reason);
      const timer = setTimeout(() => fail(failure('TIMEOUT', 'The page did not answer the overlay request.')), timeoutMs);
      signal?.addEventListener('abort', stop, { once: true });
      this.pending.set(id, {
        port,
        resolve: (value) => { cleanup(); resolve(value as T); },
        reject: fail,
      });
      try { port.postMessage({ ...message, id }); } catch (error) { fail(error); }
    });
  }

  /**
   * Waits for the pauses of an action. macOS lets the timers of a process without a visible page come up to 80 ms late,
   * and the worker's is one, so the page's timer counts too. The worker's own ends the wait if the page does not answer.
   */
  wait(tabId: number, ms: number): Promise<unknown> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      this.request(tabId, 0, { type: 'gate-wait', ms }, ms + 1_000).then(() => { clearTimeout(timer); resolve(undefined); }, () => undefined);
    });
  }

  post(tabId: number, frameId: number, message: GateRequest | ActivityUpdate | AgentPoint | DockFocus | MouseInFrame | PickMode) {
    try { this.frames.get(tabId)?.get(frameId)?.postMessage(message); } catch { /* the frame is going away */ }
  }

  /** Whether the page is known to have painted with the new mode. */
  async setRecordingMode(tabId: number, mode: RecordingMode) {
    // A new document receives the current mode when it registers.
    if (!this.frames.get(tabId)?.has(0)) return true;
    const answer = await this.request<{ painted: boolean }>(tabId, 0, { type: 'record-mode', mode }, 1_000).catch(() => undefined);
    return answer?.painted === true;
  }

  async claim(tabId: number, nonce: string, timeoutMs: number, signal?: AbortSignal): Promise<Frame | undefined> {
    const key = `${tabId}:${nonce}`;
    const end = performance.now() + timeoutMs;
    while (!this.claims.has(key)) {
      signal?.throwIfAborted();
      if (performance.now() >= end) return undefined;
      await Promise.race([this.claimed.promise, new Promise((resolve) => setTimeout(resolve, 10))]);
    }
    const frame = this.claims.get(key);
    this.claims.delete(key);
    return frame;
  }
}
