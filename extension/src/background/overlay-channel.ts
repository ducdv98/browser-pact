import type { GateRequest, OverlayRequest } from '../overlay-messages.ts';
import { failure } from './failure.ts';

interface Pending { resolve: (value: unknown) => void; reject: (reason: unknown) => void; tabId: number; frameId: number }
type Without<T, K extends string> = T extends unknown ? Omit<T, K> : never;

/** Request and reply messages between the service worker and the overlay of each frame. */
export class OverlayChannel {
  private readonly frames = new Map<number, Map<number, chrome.runtime.Port>>();
  private readonly pending = new Map<number, Pending>();
  private readonly claims = new Map<string, number>();
  private nextId = 0;

  register(tabId: number, frameId: number, port: chrome.runtime.Port) {
    let frames = this.frames.get(tabId);
    if (!frames) { frames = new Map(); this.frames.set(tabId, frames); }
    frames.set(frameId, port);
    port.onDisconnect.addListener(() => {
      if (frames.get(frameId) === port) frames.delete(frameId);
      if (!frames.size) this.frames.delete(tabId);
      for (const [id, request] of this.pending) {
        if (request.tabId === tabId && request.frameId === frameId) {
          this.pending.delete(id);
          request.reject(failure('PAGE_NAVIGATED', 'The frame went away during the input.'));
        }
      }
    });
  }

  frameIds(tabId: number) {
    return [...(this.frames.get(tabId)?.keys() ?? [])];
  }

  handle(tabId: number, frameId: number, message: OverlayRequest) {
    if (message.type === 'gate-reply') {
      const request = this.pending.get(message.id);
      if (request) { this.pending.delete(message.id); request.resolve(message.result); }
    } else if (message.type === 'claimed') {
      this.claims.set(`${tabId}:${message.nonce}`, frameId);
    }
  }

  request<T = unknown>(tabId: number, frameId: number, message: Without<GateRequest, 'id'>, timeoutMs: number, signal?: AbortSignal): Promise<T> {
    const port = this.frames.get(tabId)?.get(frameId);
    if (!port) return Promise.reject(failure('PAGE_NAVIGATED', 'The frame has no overlay; it may have navigated.'));
    const id = ++this.nextId;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(failure('TIMEOUT', 'The page did not answer the input request.')); }, timeoutMs);
      const stop = () => { clearTimeout(timer); this.pending.delete(id); reject(signal?.reason); };
      signal?.addEventListener('abort', stop, { once: true });
      this.pending.set(id, {
        tabId, frameId,
        resolve: (value) => { clearTimeout(timer); signal?.removeEventListener('abort', stop); resolve(value as T); },
        reject: (reason) => { clearTimeout(timer); signal?.removeEventListener('abort', stop); reject(reason); },
      });
      try { port.postMessage({ ...message, id }); } catch (error) { this.pending.delete(id); clearTimeout(timer); reject(error); }
    });
  }

  post(tabId: number, frameId: number, message: GateRequest) {
    try { this.frames.get(tabId)?.get(frameId)?.postMessage(message); } catch { /* the frame is going away */ }
  }

  async claim(tabId: number, nonce: string, timeoutMs: number, signal?: AbortSignal): Promise<number | undefined> {
    const key = `${tabId}:${nonce}`;
    const end = performance.now() + timeoutMs;
    while (!this.claims.has(key)) {
      signal?.throwIfAborted();
      if (performance.now() >= end) return undefined;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const frameId = this.claims.get(key);
    this.claims.delete(key);
    return frameId;
  }
}
