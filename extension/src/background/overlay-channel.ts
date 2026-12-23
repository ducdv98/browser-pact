import type { ActivityUpdate, DockFocus, GateRequest, OverlayQuery, OverlayRequest, RecordingMode } from '../overlay-messages.ts';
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
type Without<T, K extends string> = T extends unknown ? Omit<T, K> : never;

/** Request and reply messages between the service worker and the overlay of each frame. */
export class OverlayChannel {
  private readonly frames = new Map<number, Map<number, chrome.runtime.Port>>();
  private readonly pending = new Map<number, Pending>();
  private readonly claims = new Map<string, Frame>();
  private readonly humanButtons = new Set<number>();
  private readonly recordingMode: (tabId: number) => RecordingMode;
  private nextId = 0;

  constructor(recordingMode: (tabId: number) => RecordingMode = () => null) {
    this.recordingMode = recordingMode;
  }

  register(tabId: number, frameId: number, port: chrome.runtime.Port) {
    let frames = this.frames.get(tabId);
    if (!frames) { frames = new Map(); this.frames.set(tabId, frames); }
    frames.set(frameId, port);
    port.onDisconnect.addListener(() => {
      if (frames.get(frameId) === port) frames.delete(frameId);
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

  handle(tabId: number, frameId: number, port: chrome.runtime.Port, message: OverlayRequest) {
    if (this.frames.get(tabId)?.get(frameId) !== port) return;
    if (message.type === 'gate-reply') {
      const request = this.pending.get(message.id);
      if (request?.port === port) request.resolve(message.result);
    } else if (message.type === 'claimed') {
      const key = `${tabId}:${message.nonce}`;
      this.claims.set(key, { frameId, document: port });
      setTimeout(() => this.claims.delete(key), CLAIM_LIFETIME_MS);
    } else if (message.type === 'human-button') {
      this.humanButtons.add(tabId);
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

  post(tabId: number, frameId: number, message: GateRequest | ActivityUpdate | DockFocus) {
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
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const frame = this.claims.get(key);
    this.claims.delete(key);
    return frame;
  }
}
